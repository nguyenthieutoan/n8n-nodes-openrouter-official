import type { ChatOpenAI as ChatOpenAIType, ClientOptions } from '@langchain/openai';
import {
	NodeConnectionTypes,
	type ILoadOptionsFunctions,
	type INodePropertyOptions,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';
import {
	buildFallbackModelsList,
	extractModelId,
	getAiUtilities as resolveAiUtilities,
	loadOpenRouterModelEndpoints,
	normalizeOpenRouterBaseUrl,
	parseCsvOrNewlineList,
	requireN8nDependency as resolveN8nDependency,
	sanitizeSessionId,
	type OpenRouterCredentials,
} from '../shared/openRouterHelpers';

interface CacheConfig {
	enabled: boolean;
	ttl: 'default' | '1h';
	breakpoints: 'system' | 'system_and_last_user';
}

export interface ProviderRoutingConfig {
	endpoint?: string;
	fallback_providers?: string[];
	pinning_mode?: 'prefer_order' | 'strict_only';
	only?: string[];
	order?: string[];
	ignore?: string[];
	allow_fallbacks?: boolean;
	require_parameters?: boolean;
	service_tier?: string;
	sort?: string;
	sort_partition?: 'model' | 'none';
	data_collection?: 'allow' | 'deny';
	zdr?: boolean;
	models?: string[];
	reasoning_effort?: string;
	session_id?: string;
	user?: string;
	enable_response_cache?: boolean;
}

interface ContentBlock {
	type: string;
	text: string;
	cache_control?: { type: string; ttl?: string };
}

interface ChatMessage {
	role: string;
	content: string | ContentBlock[];
}

interface ChatRequestBody {
	model?: string;
	messages?: ChatMessage[];
	provider?: Record<string, unknown>;
	service_tier?: string;
	[key: string]: unknown;
}

interface OpenAIToolCall {
	function?: { arguments?: unknown };
}

interface OpenAIChoice {
	message?: { tool_calls?: OpenAIToolCall[] };
}

function isOpenAIResponseWithChoices(json: unknown): json is { choices: OpenAIChoice[] } {
	return (
		typeof json === 'object' &&
		json !== null &&
		'choices' in json &&
		Array.isArray((json as { choices: unknown }).choices)
	);
}

export function injectCacheControl(body: ChatRequestBody, config: CacheConfig): ChatRequestBody {
	if (!config.enabled) return body;

	const messages = body.messages;
	if (!Array.isArray(messages)) return body;

	const cacheMarker: ContentBlock['cache_control'] = { type: 'ephemeral' };
	if (config.ttl === '1h') {
		cacheMarker.ttl = '1h';
	}

	for (const msg of messages) {
		if (msg.role === 'system' && typeof msg.content === 'string') {
			msg.content = [
				{
					type: 'text',
					text: msg.content,
					cache_control: cacheMarker,
				},
			];
		}
	}

	if (config.breakpoints === 'system_and_last_user') {
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role === 'user' && typeof msg.content === 'string') {
				msg.content = [
					{
						type: 'text',
						text: msg.content,
						cache_control: { type: 'ephemeral' },
					},
				];
				break;
			}
		}
	}

	return body;
}

export function injectProviderRouting(
	body: ChatRequestBody,
	routing?: ProviderRoutingConfig,
): ChatRequestBody {
	if (!routing) return body;

	const provider: Record<string, unknown> =
		typeof body.provider === 'object' && body.provider !== null
			? { ...(body.provider as Record<string, unknown>) }
			: {};

	const onlyList: string[] = Array.isArray(provider.only) ? [...(provider.only as string[])] : [];
	const orderList: string[] = Array.isArray(provider.order) ? [...(provider.order as string[])] : [];

	if (Array.isArray(routing.only)) {
		for (const o of routing.only) {
			const clean = typeof o === 'string' ? o.trim() : '';
			if (clean && !onlyList.includes(clean)) {
				onlyList.push(clean);
			}
		}
	}

	const fallbackList: string[] = Array.isArray(routing.fallback_providers)
		? routing.fallback_providers.map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean)
		: [];

	for (const fb of fallbackList) {
		if (!orderList.includes(fb)) {
			orderList.push(fb);
		}
	}

	if (Array.isArray(routing.order)) {
		for (const o of routing.order) {
			const clean = typeof o === 'string' ? o.trim() : '';
			if (clean && !orderList.includes(clean)) {
				orderList.push(clean);
			}
		}
	}

	if (routing.endpoint && routing.endpoint.trim()) {
		const ep = routing.endpoint.trim();
		const hasExplicitFallbacks = fallbackList.length > 0;
		const useStrictOnly =
			routing.pinning_mode === 'strict_only' ||
			(!hasExplicitFallbacks &&
				routing.pinning_mode === undefined &&
				(routing.allow_fallbacks === false || onlyList.length > 0));

		if (hasExplicitFallbacks) {
			const idx = orderList.indexOf(ep);
			if (idx !== -1) orderList.splice(idx, 1);
			orderList.unshift(ep);
			if (routing.pinning_mode === 'strict_only') {
				for (const allowed of [ep, ...fallbackList]) {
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

	if (onlyList.length > 0) {
		provider.only = onlyList;
	}

	if (orderList.length > 0) {
		provider.order = orderList;
	}

	if (Array.isArray(routing.ignore) && routing.ignore.length > 0) {
		provider.ignore = routing.ignore;
	}

	if (routing.allow_fallbacks !== undefined) {
		provider.allow_fallbacks = routing.allow_fallbacks;
	}

	if (routing.require_parameters === true) {
		provider.require_parameters = true;
	}

	if (routing.sort && routing.sort !== 'default') {
		if (routing.sort_partition === 'none') {
			provider.sort = { by: routing.sort, partition: 'none' };
		} else {
			provider.sort = routing.sort;
		}
	}

	if (routing.data_collection && (routing.data_collection === 'allow' || routing.data_collection === 'deny')) {
		provider.data_collection = routing.data_collection;
	}

	if (routing.zdr === true) {
		provider.zdr = true;
	}

	if (Object.keys(provider).length > 0) {
		body.provider = provider;
	}

	if (routing.service_tier && routing.service_tier !== 'auto') {
		body.service_tier = routing.service_tier;
	}

	if (Array.isArray(routing.models) && routing.models.length > 0) {
		body.models = routing.models;
	}

	if (routing.reasoning_effort && routing.reasoning_effort !== 'default') {
		body.reasoning = { effort: routing.reasoning_effort };
	}

	if (routing.session_id && routing.session_id.trim()) {
		body.session_id = routing.session_id.trim().slice(0, 256);
	}

	if (routing.user && routing.user.trim()) {
		body.user = routing.user.trim();
	}

	return body;
}

export function fixEmptyToolCallArguments(json: unknown): boolean {
	if (!isOpenAIResponseWithChoices(json)) return false;

	const isInvalidArgs = (args: unknown): boolean => typeof args !== 'string' || !args.trim();

	const toolCallsToFix = json.choices
		.flatMap((choice) => choice.message?.tool_calls ?? [])
		.filter((tc) => tc.function && isInvalidArgs(tc.function.arguments));

	if (toolCallsToFix.length === 0) return false;

	for (const tc of toolCallsToFix) {
		if (!tc.function) continue;
		const { arguments: args } = tc.function;
		const isPlainObject = typeof args === 'object' && args !== null && !Array.isArray(args);
		tc.function.arguments = isPlainObject ? JSON.stringify(args) : '{}';
	}

	return true;
}

export function createCachingOpenRouterFetch(
	baseFetch: typeof globalThis.fetch,
	cacheConfig: CacheConfig,
	routingConfig?: ProviderRoutingConfig,
): typeof globalThis.fetch {
	return async (input, init) => {
		let modifiedInit = init;

		const extraHeaders: Record<string, string> = {};
		if (routingConfig?.session_id && routingConfig.session_id.trim()) {
			extraHeaders['x-session-id'] = routingConfig.session_id.trim().slice(0, 256);
		}
		if (routingConfig?.enable_response_cache === true) {
			extraHeaders['X-OpenRouter-Cache'] = 'true';
		}

		const hasExtraHeaders = Object.keys(extraHeaders).length > 0;
		const mergedHeaders = hasExtraHeaders ? new Headers(init?.headers) : undefined;
		if (mergedHeaders) {
			for (const [hk, hv] of Object.entries(extraHeaders)) {
				if (!mergedHeaders.has(hk)) {
					mergedHeaders.set(hk, hv);
				}
			}
		}

		if (init?.body && typeof init.body === 'string') {
			try {
				let body = JSON.parse(init.body) as ChatRequestBody;
				if (cacheConfig.enabled) {
					body = injectCacheControl(body, cacheConfig);
				}
				if (routingConfig) {
					body = injectProviderRouting(body, routingConfig);
				}
				modifiedInit = {
					...init,
					...(mergedHeaders ? { headers: mergedHeaders } : {}),
					body: JSON.stringify(body),
				};
			} catch {
				if (mergedHeaders) {
					modifiedInit = { ...init, headers: mergedHeaders };
				}
			}
		} else if (mergedHeaders) {
			modifiedInit = { ...init, headers: mergedHeaders };
		}

		const response = await baseFetch(input, modifiedInit);

		const contentType = response.headers.get('content-type') ?? '';
		if (!contentType.includes('json')) return response;

		const clone = response.clone();
		let json: unknown;
		try {
			json = await response.json();
		} catch {
			return clone;
		}

		if (!fixEmptyToolCallArguments(json)) return clone;

		const fixedBody = JSON.stringify(json);
		return new Response(fixedBody, {
			status: response.status,
			statusText: response.statusText,
			headers: { 'content-type': contentType },
		});
	};
}

export class OpenRouterCacheChatModel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenRouter Cache Chat Model',
		name: 'lmChatOpenRouterCache',
		icon: { light: 'file:openrouter.svg', dark: 'file:openrouter.dark.svg' },
		group: ['transform'],
		version: [1],
		description:
			'OpenRouter Chat Model with prompt caching support for reduced costs and latency',
		defaults: {
			name: 'OpenRouter Cache Chat Model',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Language Models', 'Root Nodes'],
				'Language Models': ['Chat Models (Recommended)'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://openrouter.ai/docs/guides/best-practices/prompt-caching',
					},
				],
			},
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'openRouterCommunityApi',
				required: true,
			},
		],
		requestDefaults: {
			ignoreHttpStatusErrors: true,
			baseURL: 'https://openrouter.ai/api/v1',
		},
		properties: [
			{
				displayName:
					'If using JSON response format, you must include word "json" in the prompt in your chain or agent. Also, make sure to select latest models released post November 2023.',
				name: 'notice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						'/options.responseFormat': ['json_object'],
					},
				},
			},
			{
				displayName: 'Model',
				name: 'model',
				type: 'options',
				allowArbitraryValues: true,
				description:
					'The model which will generate the completion. <a href="https://openrouter.ai/docs/models">Learn more</a>.',
				typeOptions: {
					loadOptions: {
						routing: {
							request: {
								method: 'GET',
								url: '/models?output_modalities=text',
							},
							output: {
								postReceive: [
									{
										type: 'rootProperty',
										properties: {
											property: 'data',
										},
									},
									{
										type: 'setKeyValue',
										properties: {
											name: '={{$responseItem.id}}',
											value: '={{$responseItem.id}}',
										},
									},
									{
										type: 'sort',
										properties: {
											key: 'name',
										},
									},
								],
							},
						},
					},
				},
				routing: {
					send: {
						type: 'body',
						property: 'model',
					},
				},
				default: 'anthropic/claude-sonnet-4-20250514',
			},
			{
				displayName: 'Options',
				name: 'options',
				placeholder: 'Add Option',
				description: 'Additional options to add',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Enable Prompt Caching',
						name: 'enablePromptCaching',
						type: 'boolean',
						default: true,
						description:
							'Whether to enable prompt caching to reduce costs and latency for repeated system prompts. Works with Anthropic and Gemini models via OpenRouter. <a href="https://openrouter.ai/docs/guides/best-practices/prompt-caching">Learn more</a>.',
					},
					{
						displayName: 'Cache TTL',
						name: 'cacheTtl',
						type: 'options',
						default: 'default',
						description: 'How long cached prompts are retained',
						options: [
							{
								name: '5 Minutes (Default)',
								value: 'default',
								description: 'Standard ephemeral cache. No extra write cost.',
							},
							{
								name: '1 Hour',
								value: '1h',
								description:
									'Extended cache for long-running sessions. 2x write cost on Anthropic. Not supported on Gemini (fixed ~3-5min TTL).',
							},
						],
					},
					{
						displayName: 'Cache Breakpoints',
						name: 'cacheBreakpoints',
						type: 'options',
						default: 'system',
						description: 'Which messages to mark for caching',
						options: [
							{
								name: 'System Message Only',
								value: 'system',
								description:
									'Cache the system prompt. Best for AI Agent workflows with stable instructions.',
							},
							{
								name: 'System + Last User Message',
								value: 'system_and_last_user',
								description:
									'Also cache the last user message. Useful for multi-turn conversations with long context.',
							},
						],
					},
					{
						displayName: 'Frequency Penalty',
						name: 'frequencyPenalty',
						default: 0,
						typeOptions: { maxValue: 2, minValue: -2, numberPrecision: 1 },
						description:
							"Positive values penalize new tokens based on their existing frequency in the text so far, decreasing the model's likelihood to repeat the same line verbatim",
						type: 'number',
					},
					{
						displayName: 'Maximum Number of Tokens',
						name: 'maxTokens',
						default: -1,
						description:
							'The maximum number of tokens to generate in the completion (-1 lets the provider decide)',
						type: 'number',
					},
					{
						displayName: 'Response Format',
						name: 'responseFormat',
						default: 'text',
						type: 'options',
						options: [
							{
								name: 'Text',
								value: 'text',
								description: 'Regular text response',
							},
							{
								name: 'JSON',
								value: 'json_object',
								description:
									'Enables JSON mode, which should guarantee the message the model generates is valid JSON',
							},
						],
					},
					{
						displayName: 'Presence Penalty',
						name: 'presencePenalty',
						default: 0,
						typeOptions: { maxValue: 2, minValue: -2, numberPrecision: 1 },
						description:
							"Positive values penalize new tokens based on whether they appear in the text so far, increasing the model's likelihood to talk about new topics",
						type: 'number',
					},
					{
						displayName: 'Sampling Temperature',
						name: 'temperature',
						default: 0.7,
						typeOptions: { maxValue: 2, minValue: 0, numberPrecision: 1 },
						description:
							'Controls randomness: Lowering results in less random completions. As the temperature approaches zero, the model will become deterministic and repetitive.',
						type: 'number',
					},
					{
						displayName: 'Timeout',
						name: 'timeout',
						default: 360000,
						description:
							'Maximum amount of time a request is allowed to take in milliseconds',
						type: 'number',
					},
					{
						displayName: 'Max Retries',
						name: 'maxRetries',
						default: 2,
						description: 'Maximum number of retries to attempt',
						type: 'number',
					},
					{
						displayName: 'Top P',
						name: 'topP',
						default: 1,
						typeOptions: { maxValue: 1, minValue: 0, numberPrecision: 1 },
						description:
							'Controls diversity via nucleus sampling: 0.5 means half of all likelihood-weighted options are considered. We generally recommend altering this or temperature but not both.',
						type: 'number',
					},
					{
						displayName: 'Reasoning Effort',
						name: 'reasoningEffort',
						type: 'options',
						default: 'default',
						description: 'Control reasoning effort for supported reasoning models',
						options: [
							{ name: 'Default (Model Default)', value: 'default' },
							{ name: 'None', value: 'none' },
							{ name: 'Minimal', value: 'minimal' },
							{ name: 'Low', value: 'low' },
							{ name: 'Medium', value: 'medium' },
							{ name: 'High', value: 'high' },
							{ name: 'Extra High (xhigh)', value: 'xhigh' },
							{ name: 'Max', value: 'max' },
						],
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'google/gemini-2.5-flash, openai/gpt-4o-mini',
						description:
							'Comma- or newline-separated backup OpenRouter model IDs (e.g. openai/gpt-4o-mini) tried automatically if the primary model fails. For backup providers of the same model, use Fallback Providers instead.',
					},
					{
						displayName: 'Provider / Endpoint',
						name: 'providerEndpoint',
						type: 'options',
						allowArbitraryValues: true,
						typeOptions: {
							loadOptionsMethod: 'getProviders',
							loadOptionsDependsOn: ['model.value', 'model'],
						},
						default: '',
						description:
							'Route requests to a specific provider endpoint for this model. <a href="https://openrouter.ai/docs/guides/routing/provider-selection">Learn more</a>.',
					},
					{
						displayName: 'Fallback Providers',
						name: 'fallbackProviders',
						type: 'multiOptions',
						allowArbitraryValues: true,
						typeOptions: {
							loadOptionsMethod: 'getFallbackProviders',
							loadOptionsDependsOn: ['model.value', 'model'],
						},
						default: [],
						description:
							'Backup provider endpoints for the same model tried in order if the primary Provider / Endpoint fails or is rate-limited',
					},
					{
						displayName: 'Provider Selection Behavior',
						name: 'providerPinningMode',
						type: 'options',
						default: 'prefer_order',
						description: 'Whether the selected provider is preferred with failover or strictly locked',
						options: [
							{
								name: 'Prefer First (Soft Order + Failover)',
								value: 'prefer_order',
								description: 'Puts the provider first in provider.order and allows failover if unavailable',
							},
							{
								name: 'Lock Strictly (Hard Only - No Failover Outside)',
								value: 'strict_only',
								description: 'Puts the provider in provider.only so requests never route outside it',
							},
						],
					},
					{
						displayName: 'Custom Provider Order',
						name: 'customProviderOrder',
						type: 'string',
						default: '',
						placeholder: 'anthropic, google-vertex, amazon-bedrock',
						description: 'Comma- or newline-separated provider slugs to try in priority order (soft preference)',
					},
					{
						displayName: 'Restrict Providers (Only)',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'anthropic, amazon-bedrock',
						description: 'Comma- or newline-separated allowlist of provider slugs. Never routes outside this list.',
					},
					{
						displayName: 'Ignore Providers',
						name: 'customProvidersIgnore',
						type: 'string',
						default: '',
						placeholder: 'deepinfra, together',
						description: 'Comma- or newline-separated provider slugs to exclude from routing',
					},
					{
						displayName: 'Allow Fallbacks',
						name: 'allowFallbacks',
						type: 'boolean',
						default: true,
						description:
							'Whether to allow fallback to other providers if the selected provider is unavailable or rate-limited. Set to false to pin strictly.',
					},
					{
						displayName: 'Require Parameters',
						name: 'requireParameters',
						type: 'boolean',
						default: false,
						description:
							'Whether to route only to providers that support all parameters included in the request',
					},
					{
						displayName: 'Service Tier',
						name: 'serviceTier',
						type: 'options',
						default: 'auto',
						description:
							'Select an inference service tier. Flex tier offers significant cost savings; Ultrafast prioritizes lowest-latency endpoints.',
						options: [
							{
								name: 'Auto (Default)',
								value: 'auto',
								description: 'Standard routing without forcing a service tier',
							},
							{
								name: 'Flex',
								value: 'flex',
								description:
									'Route to flex pricing endpoints (e.g. Google AI Studio Flex) for lowest costs',
							},
							{
								name: 'Priority',
								value: 'priority',
								description:
									'Route to priority endpoints for higher throughput and reduced queueing',
							},
							{
								name: 'Ultrafast',
								value: 'ultrafast',
								description:
									'Prefer ultrafast endpoints and fall back to priority, then default endpoints',
							},
						],
					},
					{
						displayName: 'Provider Sort',
						name: 'providerSort',
						type: 'options',
						default: 'default',
						description: 'How to sort providers dynamically when routing',
						options: [
							{
								name: 'Default',
								value: 'default',
								description: 'Use OpenRouter default sorting',
							},
							{
								name: 'Price (Lowest First)',
								value: 'price',
								description: 'Sort providers by lowest price first',
							},
							{
								name: 'Throughput (Fastest First)',
								value: 'throughput',
								description: 'Sort providers by highest token throughput',
							},
							{
								name: 'Latency (Lowest TTFT)',
								value: 'latency',
								description: 'Sort providers by lowest time-to-first-token',
							},
						],
					},
					{
						displayName: 'Sort Partition (With Fallback Models)',
						name: 'sortPartition',
						type: 'options',
						default: 'model',
						description: 'How endpoints are grouped when sorting across multiple fallback models',
						options: [
							{
								name: 'By Model (Try Primary First)',
								value: 'model',
								description: 'Try all endpoints of the primary model before backup models',
							},
							{
								name: 'None (Sort Globally Across All Models)',
								value: 'none',
								description: 'Sort all endpoints across primary and fallback models together',
							},
						],
					},
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zdr',
						type: 'boolean',
						default: false,
						description: 'Whether to restrict routing strictly to OpenRouter Zero Data Retention (ZDR) endpoints',
					},
					{
						displayName: 'Data Collection Policy',
						name: 'dataCollection',
						type: 'options',
						default: 'default',
						description: 'Whether to allow or deny providers that may retain or train on data',
						options: [
							{
								name: 'Default',
								value: 'default',
								description: 'Allow according to OpenRouter account settings',
							},
							{
								name: 'Deny (No Training / Retention)',
								value: 'deny',
								description: 'Only route to providers with zero data collection policies',
							},
							{
								name: 'Allow',
								value: 'allow',
								description: 'Allow providers regardless of retention policy',
							},
						],
					},
					{
						displayName: 'Enable Response Caching',
						name: 'enableResponseCache',
						type: 'boolean',
						default: false,
						description:
							'Whether to send X-OpenRouter-Cache: true for exact-match response caching with zero billing on cache hits',
					},
					{
						displayName: 'Session ID (Sticky Cache & Logs)',
						name: 'sessionId',
						type: 'string',
						default: '',
						placeholder: '={{ $json.sessionId }}',
						description:
							'Stable session ID (max 256 chars) for immediate sticky prompt caching and cross-modality log grouping',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						placeholder: '={{ $json.userId }}',
						description: 'End-user identifier for OpenRouter usage attribution',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			async getProviders(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				return loadOpenRouterModelEndpoints(this, true);
			},
			async getFallbackProviders(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				return loadOpenRouterModelEndpoints(this, false);
			},
		},
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const credentials = (await this.getCredentials('openRouterCommunityApi')) as OpenRouterCredentials;
		const baseUrl = normalizeOpenRouterBaseUrl(credentials.baseUrl);
		const modelName = extractModelId(this.getNodeParameter('model', itemIndex));

		const options = (this.getNodeParameter('options', itemIndex, {}) as {
			enablePromptCaching?: boolean;
			cacheTtl?: 'default' | '1h';
			cacheBreakpoints?: 'system' | 'system_and_last_user';
			frequencyPenalty?: number;
			maxTokens?: number;
			maxRetries?: number;
			timeout?: number;
			presencePenalty?: number;
			temperature?: number;
			topP?: number;
			responseFormat?: 'text' | 'json_object';
			reasoningEffort?: string;
			fallbackModels?: string;
			providerEndpoint?: string;
			fallbackProviders?: string[];
			providerPinningMode?: 'prefer_order' | 'strict_only';
			allowFallbacks?: boolean;
			requireParameters?: boolean;
			serviceTier?: string;
			customProvidersOnly?: string;
			customProviderOrder?: string;
			customProvidersIgnore?: string;
			providerSort?: string;
			sortPartition?: 'model' | 'none';
			zdr?: boolean;
			dataCollection?: 'allow' | 'deny' | 'default';
			enableResponseCache?: boolean;
			sessionId?: string;
			user?: string;
		}) || {};

		const cacheConfig: CacheConfig = {
			enabled: options.enablePromptCaching !== false,
			ttl: options.cacheTtl ?? 'default',
			breakpoints: options.cacheBreakpoints ?? 'system',
		};

		const routingConfig: ProviderRoutingConfig = {};
		if (options.providerEndpoint && options.providerEndpoint.trim()) {
			routingConfig.endpoint = options.providerEndpoint.trim();
		}
		const fallbackProviders = parseCsvOrNewlineList(options.fallbackProviders);
		if (fallbackProviders.length > 0) {
			routingConfig.fallback_providers = fallbackProviders;
		}
		if (options.providerPinningMode) {
			routingConfig.pinning_mode = options.providerPinningMode;
		}
		const only = parseCsvOrNewlineList(options.customProvidersOnly);
		if (only.length > 0) routingConfig.only = only;

		const order = parseCsvOrNewlineList(options.customProviderOrder);
		if (order.length > 0) routingConfig.order = order;

		const ignore = parseCsvOrNewlineList(options.customProvidersIgnore);
		if (ignore.length > 0) routingConfig.ignore = ignore;

		if (options.allowFallbacks === false) {
			routingConfig.allow_fallbacks = false;
		}
		if (options.requireParameters === true) {
			routingConfig.require_parameters = true;
		}
		if (options.serviceTier && options.serviceTier !== 'auto') {
			routingConfig.service_tier = options.serviceTier;
		}
		if (options.providerSort && options.providerSort !== 'default') {
			routingConfig.sort = options.providerSort;
		}
		if (options.sortPartition === 'none') {
			routingConfig.sort_partition = 'none';
		}
		if (options.zdr === true) {
			routingConfig.zdr = true;
		}
		if (options.dataCollection && options.dataCollection !== 'default') {
			routingConfig.data_collection = options.dataCollection as 'allow' | 'deny';
		}

		const fallbackModels = buildFallbackModelsList(modelName, options.fallbackModels);
		if (fallbackModels) {
			routingConfig.models = fallbackModels;
		}
		if (options.reasoningEffort && options.reasoningEffort !== 'default') {
			routingConfig.reasoning_effort = options.reasoningEffort;
		}
		const sessionId = sanitizeSessionId(options.sessionId, credentials.defaultSessionId);
		if (sessionId) {
			routingConfig.session_id = sessionId;
		}
		if (options.user && options.user.trim()) {
			routingConfig.user = options.user.trim();
		}
		if (options.enableResponseCache === true) {
			routingConfig.enable_response_cache = true;
		}

		const activeRoutingConfig: ProviderRoutingConfig | undefined =
			Object.keys(routingConfig).length > 0 ? routingConfig : undefined;

		const modelKwargs: Record<string, unknown> = {};
		if (options.responseFormat && options.responseFormat !== 'text') {
			modelKwargs.response_format = { type: options.responseFormat };
		}

		const appTitle = credentials.appName || 'n8n OpenRouter Node';
		const configuration: ClientOptions = {
			baseURL: baseUrl,
			defaultHeaders: {
				'HTTP-Referer': credentials.siteUrl || 'https://n8n.io',
				'X-Title': appTitle,
				'X-OpenRouter-Title': appTitle,
			},
			fetch: createCachingOpenRouterFetch(globalThis.fetch, cacheConfig, activeRoutingConfig) as any,
		};

		const modelConfig: Record<string, any> = {
			apiKey: credentials.apiKey,
			model: modelName,
			maxRetries: options.maxRetries ?? 2,
			configuration,
		};

		if (options.temperature !== undefined) modelConfig.temperature = options.temperature;
		if (options.maxTokens !== undefined && options.maxTokens !== -1) modelConfig.maxTokens = options.maxTokens;
		if (options.topP !== undefined) modelConfig.topP = options.topP;
		if (options.frequencyPenalty !== undefined) modelConfig.frequencyPenalty = options.frequencyPenalty;
		if (options.presencePenalty !== undefined) modelConfig.presencePenalty = options.presencePenalty;
		if (options.timeout !== undefined) modelConfig.timeout = options.timeout;
		if (Object.keys(modelKwargs).length > 0) modelConfig.modelKwargs = modelKwargs;

		const aiUtilities = getAiUtilities();
		if (aiUtilities && aiUtilities.N8nLlmTracing) {
			modelConfig.callbacks = [new aiUtilities.N8nLlmTracing(this)];
		}

		const { ChatOpenAI } = requireN8nDependency('@langchain/openai');
		const model = new ChatOpenAI(modelConfig) as ChatOpenAIType;

		return {
			response: model,
		};
	}
}

export function requireN8nDependency(dependencyName: string): any {
	return resolveN8nDependency(dependencyName);
}

export function getAiUtilities(): any {
	return resolveAiUtilities(false);
}
