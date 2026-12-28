import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';
import * as path from 'path';

export const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export interface OpenRouterCredentials {
	apiKey: string;
	baseUrl?: string;
	siteUrl?: string;
	appName?: string;
	defaultSessionId?: string;
}

export interface OpenRouterProviderOptionsInput {
	providerEndpoint?: string;
	fallbackProviders?: string[] | string;
	providerPinningMode?: 'prefer_order' | 'strict_only';
	customProviderOrder?: string;
	customProvidersOnly?: string;
	customProvidersIgnore?: string;
	allowFallbacks?: boolean;
	requireParameters?: boolean;
	providerSort?: 'default' | 'price' | 'throughput' | 'latency';
	sortPartition?: 'model' | 'none';
	dataCollection?: 'default' | 'allow' | 'deny';
	zdr?: boolean;
	serviceTier?: string;
	quantizations?: string;
	maxPromptPrice?: number;
	maxCompletionPrice?: number;
}

export interface OpenRouterProviderRoutingResult {
	provider?: Record<string, unknown>;
	service_tier?: string;
}

export function normalizeOpenRouterBaseUrl(baseUrl?: string): string {
	const raw = (baseUrl || DEFAULT_OPENROUTER_BASE_URL).trim();
	return raw.replace(/\/+$/, '') || DEFAULT_OPENROUTER_BASE_URL;
}

export function parseCsvOrNewlineList(input: unknown): string[] {
	if (Array.isArray(input)) {
		return input.map((s) => String(s).trim()).filter(Boolean);
	}
	if (typeof input === 'string') {
		return input
			.split(/[,\r\n]+/)
			.map((s) => s.trim())
			.filter(Boolean);
	}
	return [];
}

export function extractModelId(rawModel: unknown): string {
	if (rawModel && typeof rawModel === 'object' && 'value' in rawModel) {
		return String((rawModel as { value?: unknown }).value || '').trim();
	}
	return String(rawModel || '').trim();
}

export function sanitizeSessionId(sessionId?: string, defaultSessionId?: string): string | undefined {
	const raw = (sessionId || defaultSessionId || '').trim();
	return raw ? raw.slice(0, 256) : undefined;
}

export function buildOpenRouterHeaders(
	credentials: Partial<OpenRouterCredentials> | undefined,
	extra?: {
		defaultTitle?: string;
		siteUrlOverride?: string;
		siteTitleOverride?: string;
		sessionId?: string;
		enableResponseCache?: boolean;
		contentTypeJson?: boolean;
	},
): Record<string, string> {
	const siteUrl = (extra?.siteUrlOverride || credentials?.siteUrl || 'https://n8n.io').trim();
	const appTitle = (
		extra?.siteTitleOverride ||
		credentials?.appName ||
		extra?.defaultTitle ||
		'n8n OpenRouter Node'
	).trim();

	const headers: Record<string, string> = {
		'HTTP-Referer': siteUrl,
		'X-Title': appTitle,
		'X-OpenRouter-Title': appTitle,
	};

	if (credentials?.apiKey) {
		headers.Authorization = `Bearer ${credentials.apiKey}`;
	}

	if (extra?.contentTypeJson) {
		headers['Content-Type'] = 'application/json';
	}

	const sid = sanitizeSessionId(extra?.sessionId, credentials?.defaultSessionId);
	if (sid) {
		headers['x-session-id'] = sid;
	}

	if (extra?.enableResponseCache === true) {
		headers['X-OpenRouter-Cache'] = 'true';
	}

	return headers;
}

/**
 * Builds the OpenRouter `models` fallback array when fallback models are configured.
 * Deduplicates entries and guarantees the primary model is placed first.
 */
export function buildFallbackModelsList(primaryModel: string, fallbackModelsInput: unknown): string[] | undefined {
	const fallbacks = parseCsvOrNewlineList(fallbackModelsInput);
	if (fallbacks.length === 0) return undefined;

	const list: string[] = [];
	const cleanPrimary = primaryModel.trim();
	if (cleanPrimary) {
		list.push(cleanPrimary);
	}
	for (const fb of fallbacks) {
		if (!list.includes(fb)) {
			list.push(fb);
		}
	}
	return list.length > 1 ? list : undefined;
}

/**
 * Builds OpenRouter `provider` routing preferences and optional `service_tier`.
 *
 * Provider Pinning behavior for `providerEndpoint`:
 * - `providerPinningMode === 'prefer_order'` -> puts endpoint first in `provider.order` (allows failover).
 * - `providerPinningMode === 'strict_only'`  -> puts endpoint in `provider.only` (strict lock, no failover outside list).
 * - `providerPinningMode === undefined`:
 *     - If `allowFallbacks === false` or `customProvidersOnly` is set -> puts endpoint in `provider.only` (preserves legacy strict behavior).
 *     - Otherwise -> puts endpoint first in `provider.order` so default `Allow Fallbacks: true` actually works!
 */
export function buildOpenRouterProviderObject(
	options: OpenRouterProviderOptionsInput | undefined,
	capabilities?: {
		supportsSort?: boolean;
		supportsZdr?: boolean;
		supportsServiceTier?: boolean;
		supportsMaxPrice?: boolean;
	},
): OpenRouterProviderRoutingResult {
	if (!options || typeof options !== 'object') return {};

	const supportsSort = capabilities?.supportsSort !== false;
	const supportsZdr = capabilities?.supportsZdr !== false;
	const supportsServiceTier = capabilities?.supportsServiceTier !== false;
	const supportsMaxPrice = capabilities?.supportsMaxPrice !== false;

	const provider: Record<string, unknown> = {};
	const onlyList = parseCsvOrNewlineList(options.customProvidersOnly);
	const fallbackProvidersList = parseCsvOrNewlineList(options.fallbackProviders);
	const customOrderList = parseCsvOrNewlineList(options.customProviderOrder);
	const orderList: string[] = [];
	for (const p of [...fallbackProvidersList, ...customOrderList]) {
		if (!orderList.includes(p)) orderList.push(p);
	}
	const ignoreList = parseCsvOrNewlineList(options.customProvidersIgnore);

	if (options.providerEndpoint && typeof options.providerEndpoint === 'string' && options.providerEndpoint.trim()) {
		const ep = options.providerEndpoint.trim();
		const hasExplicitFallbacks = fallbackProvidersList.length > 0;
		const useStrictOnly =
			options.providerPinningMode === 'strict_only' ||
			(!hasExplicitFallbacks &&
				options.providerPinningMode === undefined &&
				(options.allowFallbacks === false || onlyList.length > 0));

		if (hasExplicitFallbacks) {
			// Primary endpoint goes first, followed by selected fallbackProviders in order
			const idx = orderList.indexOf(ep);
			if (idx !== -1) orderList.splice(idx, 1);
			orderList.unshift(ep);
			if (options.providerPinningMode === 'strict_only') {
				for (const allowed of [ep, ...fallbackProvidersList]) {
					if (!onlyList.includes(allowed)) onlyList.push(allowed);
				}
			}
		} else if (useStrictOnly) {
			if (!onlyList.includes(ep)) onlyList.unshift(ep);
		} else {
			const idx = orderList.indexOf(ep);
			if (idx !== -1) orderList.splice(idx, 1);
			orderList.unshift(ep);
		}
	}

	if (onlyList.length > 0) provider.only = onlyList;
	if (orderList.length > 0) provider.order = orderList;
	if (ignoreList.length > 0) provider.ignore = ignoreList;

	if (options.allowFallbacks === false) {
		provider.allow_fallbacks = false;
	}

	if (options.requireParameters === true) {
		provider.require_parameters = true;
	}

	if (supportsSort && options.providerSort && options.providerSort !== 'default') {
		if (options.sortPartition === 'none') {
			provider.sort = { by: options.providerSort, partition: 'none' };
		} else {
			provider.sort = options.providerSort;
		}
	}

	if (options.dataCollection && options.dataCollection !== 'default') {
		provider.data_collection = options.dataCollection;
	}

	if (supportsZdr && options.zdr === true) {
		provider.zdr = true;
	}

	const quantizations = parseCsvOrNewlineList(options.quantizations);
	if (quantizations.length > 0) {
		provider.quantizations = quantizations;
	}

	if (supportsMaxPrice) {
		const maxPrice: Record<string, number> = {};
		if (typeof options.maxPromptPrice === 'number' && options.maxPromptPrice > 0) {
			maxPrice.prompt = options.maxPromptPrice;
		}
		if (typeof options.maxCompletionPrice === 'number' && options.maxCompletionPrice > 0) {
			maxPrice.completion = options.maxCompletionPrice;
		}
		if (Object.keys(maxPrice).length > 0) {
			provider.max_price = maxPrice;
		}
	}

	const result: OpenRouterProviderRoutingResult = {};
	if (Object.keys(provider).length > 0) {
		result.provider = provider;
	}
	if (supportsServiceTier && options.serviceTier && options.serviceTier !== 'auto') {
		result.service_tier = options.serviceTier;
	}
	return result;
}

export async function loadOpenRouterModelEndpoints(
	context: ILoadOptionsFunctions,
	includeDefaultOption = true,
): Promise<INodePropertyOptions[]> {
	let credentials: OpenRouterCredentials | undefined;
	try {
		credentials = (await context.getCredentials('openRouterCommunityApi')) as OpenRouterCredentials;
	} catch {}

	let model = '';
	try {
		const curr = context.getCurrentNodeParameter('model') as any;
		model = extractModelId(curr);
	} catch {}
	if (!model) {
		try {
			const raw = context.getNodeParameter('model', 0) as any;
			model = extractModelId(raw);
		} catch {}
	}

	if (!model) {
		if (!includeDefaultOption) return [];
		return [
			{
				name: 'Default / Auto (Select a model above first)',
				value: '',
				description: 'OpenRouter will route requests automatically',
			},
		];
	}

	const cleanModel = model.startsWith('~') ? model.substring(1) : model;
	// Strip routing variant suffix (:free, :nitro, :floor, :online, :exacto, :extended, :thinking) for endpoints lookup
	const lookupModel = cleanModel.split(':')[0];
	const baseUrl = normalizeOpenRouterBaseUrl(credentials?.baseUrl);
	const url = `${baseUrl}/models/${lookupModel}/endpoints`;

	try {
		const headers = buildOpenRouterHeaders(credentials, { defaultTitle: 'n8n OpenRouter Node' });

		const response = await context.helpers.request({
			method: 'GET',
			url,
			headers,
			json: true,
		});

		const endpoints = response?.data?.endpoints || [];
		if (!Array.isArray(endpoints) || endpoints.length === 0) {
			if (!includeDefaultOption) return [];
			return [
				{
					name: 'Default / Auto (OpenRouter automatic routing)',
					value: '',
					description: 'OpenRouter routes automatically to the best provider for this model',
				},
			];
		}

		const options: INodePropertyOptions[] = includeDefaultOption
			? [
					{
						name: 'Default / Auto (OpenRouter automatic routing)',
						value: '',
						description: 'Allow OpenRouter to select the best provider automatically',
					},
				]
			: [];

		for (const ep of endpoints) {
			const tag = ep.tag || '';
			if (!tag) continue;
			const providerName = ep.provider_name || 'Unknown Provider';
			const quant = ep.quantization && ep.quantization !== 'unknown' ? ` [${ep.quantization}]` : '';

			const promptNum = ep.pricing?.prompt !== undefined ? parseFloat(ep.pricing.prompt) : NaN;
			const compNum = ep.pricing?.completion !== undefined ? parseFloat(ep.pricing.completion) : NaN;
			const promptPerM = !Number.isNaN(promptNum) ? (promptNum * 1_000_000).toFixed(2) : '';
			const compPerM = !Number.isNaN(compNum) ? (compNum * 1_000_000).toFixed(2) : '';
			const pricingStr = promptPerM && compPerM ? ` ($${promptPerM} / $${compPerM} per 1M tokens)` : '';

			let label = `${providerName}: ${tag}${quant}${pricingStr}`;
			if (tag.includes('/flex') && !label.includes('Flex')) {
				label = `${providerName} (Flex): ${tag}${quant}${pricingStr}`;
			} else if (tag.includes('/priority') && !label.includes('Priority')) {
				label = `${providerName} (Priority): ${tag}${quant}${pricingStr}`;
			}

			const flags: string[] = [];
			if (ep.status !== undefined && ep.status !== 0) flags.push('Degraded');
			if (ep.supports_implicit_caching) flags.push('Implicit-Cache');
			const flagsStr = flags.length > 0 ? ` [${flags.join(', ')}]` : '';

			const uptime =
				ep.uptime_last_1d !== null && ep.uptime_last_1d !== undefined
					? ` | 24h Uptime: ${Number(ep.uptime_last_1d).toFixed(1)}%`
					: '';
			const contextLen = ep.context_length ? ` | Context: ${ep.context_length.toLocaleString()}` : '';

			options.push({
				name: `${label}${flagsStr}`,
				value: tag,
				description: `Provider: ${providerName} | Tag: ${tag}${contextLen}${uptime}`,
			});
		}

		return options;
	} catch {
		if (!includeDefaultOption) return [];
		return [
			{
				name: 'Default / Auto (OpenRouter automatic routing)',
				value: '',
				description: 'OpenRouter will route requests automatically',
			},
		];
	}
}

export function requireN8nDependency(dependencyName: string): any {
	try {
		return require(dependencyName);
	} catch (_) {}

	const tryRequire = (targetPath: string) => {
		try {
			return require(targetPath);
		} catch (_) {
			return null;
		}
	};

	const candidateDirs: string[] = [];

	let currentDir = __dirname;
	while (currentDir) {
		candidateDirs.push(currentDir);
		const parent = path.dirname(currentDir);
		if (parent === currentDir) break;
		currentDir = parent;
	}

	try {
		if (process.cwd()) {
			let cwdDir = process.cwd();
			while (cwdDir) {
				candidateDirs.push(cwdDir);
				const parent = path.dirname(cwdDir);
				if (parent === cwdDir) break;
				cwdDir = parent;
			}
		}
	} catch (_) {}

	if (require.main && require.main.filename) {
		try {
			let mainDir = path.dirname(require.main.filename);
			while (mainDir) {
				candidateDirs.push(mainDir);
				const parent = path.dirname(mainDir);
				if (parent === mainDir) break;
				mainDir = parent;
			}
		} catch (_) {}
	}

	for (const gp of [
		'/home/node',
		'/data',
		'/usr/local/lib/node_modules/n8n',
		'/usr/local/lib/node_modules',
		'/usr/lib/node_modules',
		'/opt/n8n',
	]) {
		candidateDirs.push(gp);
	}

	for (const pkg of ['@n8n/n8n-nodes-langchain', 'n8n-nodes-base', 'n8n-workflow', 'n8n']) {
		try {
			const pkgPath = require.resolve(pkg);
			let dir = path.dirname(pkgPath);
			while (dir) {
				candidateDirs.push(dir);
				const parent = path.dirname(dir);
				if (parent === dir) break;
				dir = parent;
			}
		} catch (_) {}
	}

	const uniqueDirs = [...new Set(candidateDirs)];

	for (const sDir of uniqueDirs) {
		try {
			const resolved = require.resolve(dependencyName, { paths: [sDir] });
			const res = tryRequire(resolved);
			if (res) return res;
		} catch (_) {}
	}

	for (const dir of uniqueDirs) {
		let res = tryRequire(path.join(dir, 'node_modules', dependencyName));
		if (res) return res;

		res = tryRequire(
			path.join(dir, 'node_modules', '@n8n', 'n8n-nodes-langchain', 'node_modules', dependencyName),
		);
		if (res) return res;

		res = tryRequire(path.join(dir, dependencyName));
		if (res) return res;
	}

	throw new Error(`Could not resolve ${dependencyName} from n8n's runtime`);
}

export function getAiUtilities(withFallback = false): any {
	try {
		const dep = ['@n8n', 'ai-utilities'].join('/');
		return requireN8nDependency(dep);
	} catch {
		if (!withFallback) return null;
		return {
			getConnectionHintNoticeField: () => ({
				displayName: '',
				name: 'notice',
				type: 'notice',
				default: '',
			}),
			logWrapper: (instance: any) => instance,
		};
	}
}
