import {
	NodeConnectionTypes,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type ILoadOptionsFunctions,
	type INodePropertyOptions,
	type SupplyData,
	type INodeListSearchResult,
} from 'n8n-workflow';
import {
	buildOpenRouterProviderObject,
	extractModelId,
	getAiUtilities as getSharedAiUtilities,
	loadOpenRouterModelEndpoints,
	normalizeOpenRouterBaseUrl,
	requireN8nDependency,
	sanitizeSessionId,
	type OpenRouterCredentials,
	type OpenRouterProviderOptionsInput,
} from '../shared/openRouterHelpers';

export { requireN8nDependency };

export function getAiUtilities(): any {
	return getSharedAiUtilities(true);
}

export class RerankerOpenRouter implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenRouter Reranker',
		name: 'rerankerOpenRouter',
		icon: { light: 'file:openrouter.svg', dark: 'file:openrouter.dark.svg' },
		group: ['transform'],
		version: 1,
		description: 'Use OpenRouter to reorder documents by relevance to the given query',
		defaults: {
			name: 'OpenRouter Reranker',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Rerankers'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://openrouter.ai/docs/guides/overview/multimodal/rerank',
					},
				],
			},
		},
		inputs: [],
		outputs: [NodeConnectionTypes.AiReranker],
		outputNames: ['Compressor'],
		credentials: [
			{
				name: 'openRouterCommunityApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Model',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'voyageai/rerank-3-lite' },
				required: true,
				description: 'The OpenRouter model to use for reranking',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'searchModels',
							searchable: true,
						},
					},
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
						placeholder: 'voyageai/rerank-3-lite',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '.*',
									errorMessage: 'Not a valid model ID',
								},
							},
						],
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Top N',
						name: 'topN',
						type: 'number',
						typeOptions: {
							minValue: 0,
							numberPrecision: 0,
						},
						default: 0,
						description:
							'Maximum number of top-ranked documents to return (0 returns all scored documents)',
					},
					{
						displayName: 'Fallback to Original Order on Error',
						name: 'fallbackOnError',
						type: 'boolean',
						default: false,
						description:
							'Whether to return the original document order instead of failing if the rerank API request fails',
					},
					{
						displayName: 'Provider Endpoint',
						name: 'providerEndpoint',
						type: 'options',
						allowArbitraryValues: true,
						typeOptions: {
							loadOptionsMethod: 'getProviders',
							loadOptionsDependsOn: ['model.value', 'model'],
						},
						default: '',
						description:
							'Select a specific provider endpoint for this rerank model. Leave on Default / Auto for automatic routing and failover.',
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
							'Backup provider endpoints for the same rerank model tried in order if the primary provider fails',
					},
					{
						displayName: 'Provider Endpoint Mode',
						name: 'providerPinningMode',
						type: 'options',
						options: [
							{
								name: 'Prefer First with Failover (provider.order)',
								value: 'prefer_order',
								description: 'Try the selected provider first and automatically fail over if unavailable',
							},
							{
								name: 'Strict Lock Only (provider.only)',
								value: 'strict_only',
								description: 'Restrict execution strictly to the selected provider without falling back',
							},
						],
						default: 'prefer_order',
						description: "How 'providerEndpoint' should be enforced by OpenRouter routing",
					},
					{
						displayName: 'Allow Provider Fallbacks',
						name: 'allowFallbacks',
						type: 'boolean',
						default: true,
						description:
							'Whether to allow OpenRouter to automatically fall back to backup providers if the preferred provider fails',
					},
					{
						displayName: 'Custom Provider Order',
						name: 'customProviderOrder',
						type: 'string',
						default: '',
						placeholder: 'cohere, voyageai',
						description: 'Comma-separated list of provider slugs to try in priority order',
					},
					{
						displayName: 'Only Allow Providers',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'cohere',
						description: 'Comma-separated allowlist of provider slugs permitted to serve requests',
					},
					{
						displayName: 'Ignore Providers',
						name: 'customProvidersIgnore',
						type: 'string',
						default: '',
						placeholder: 'provider-slug',
						description: 'Comma-separated list of provider slugs to exclude from routing',
					},
					{
						displayName: 'Provider Sort Strategy',
						name: 'providerSort',
						type: 'options',
						options: [
							{ name: 'Default (OpenRouter Auto)', value: 'default' },
							{ name: 'Lowest Price', value: 'price' },
							{ name: 'Highest Throughput', value: 'throughput' },
							{ name: 'Lowest Latency', value: 'latency' },
						],
						default: 'default',
						description: 'Prioritize providers by price, throughput, or latency',
					},
					{
						displayName: 'Data Collection Policy',
						name: 'dataCollection',
						type: 'options',
						options: [
							{ name: 'Default (Account Setting)', value: 'default' },
							{ name: 'Allow', value: 'allow' },
							{ name: 'Deny (No Training / Logging)', value: 'deny' },
						],
						default: 'default',
						description: 'Control whether providers that retain or train on user data may serve requests',
					},
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zdr',
						type: 'boolean',
						default: false,
						description: 'Whether to restrict routing strictly to Zero Data Retention (ZDR) endpoints',
					},
					{
						displayName: 'Session ID',
						name: 'sessionId',
						type: 'string',
						default: '',
						placeholder: 'rag-session-123',
						description: 'Optional identifier (max 256 chars) for grouping related requests in OpenRouter observability',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						placeholder: 'user-1234',
						description: 'Optional stable identifier for your end-user forwarded to OpenRouter analytics',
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
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				let models: any[] = [];
				try {
					let credentials: Partial<OpenRouterCredentials> | undefined;
					try {
						credentials = (await this.getCredentials('openRouterCommunityApi')) as Partial<OpenRouterCredentials>;
					} catch (_) {}

					const headers: Record<string, string> = {};
					if (credentials?.apiKey) {
						headers.Authorization = `Bearer ${credentials.apiKey}`;
					}

					const baseUrl = normalizeOpenRouterBaseUrl(credentials?.baseUrl);
					const response = await this.helpers.request({
						method: 'GET',
						url: `${baseUrl}/models?output_modalities=rerank`,
						headers,
						json: true,
					});

					if (response && Array.isArray(response.data)) {
						models = response.data;
					}
				} catch (error) {
					// Fallback to known reranker models if network or API request fails
					models = [
						{
							id: 'voyageai/rerank-3-lite',
							name: 'VoyageAI by MongoDB: rerank-3-lite',
							description: 'High-speed, low-latency reranker with 32k context',
						},
						{
							id: 'voyageai/rerank-3',
							name: 'VoyageAI by MongoDB: rerank-3',
							description: 'Top-tier reranking quality optimized for deep RAG retrieval',
						},
						{
							id: 'qwen/qwen3-reranker-8b',
							name: 'Qwen3 Reranker 8B',
							description: 'Alibaba Cloud 8B multilingual reranker with 40k context',
						},
						{
							id: 'cohere/rerank-v3.5',
							name: 'Cohere: Rerank v3.5',
							description: 'Cohere foundation reranking model for semantic search',
						},
						{
							id: 'cohere/rerank-4-pro',
							name: 'Cohere: Rerank 4 Pro',
							description: 'High-capability 32k context search foundation model',
						},
						{
							id: 'nvidia/llama-nemotron-rerank-vl-1b-v2:free',
							name: 'NVIDIA: Llama Nemotron Rerank VL 1B V2 (free)',
							description: 'Free multimodal reranker from NVIDIA for text and document images',
						},
					];
				}

				const results = models.map((m: any) => {
					const displayName = m.name ? `${m.name} (${m.id})` : (m.id.startsWith('~') ? m.id.substring(1) : m.id);
					let desc = m.description || '';
					if (m.pricing) {
						const promptPrice = m.pricing.prompt && m.pricing.prompt !== '0'
							? `$${(parseFloat(m.pricing.prompt) * 1000000).toFixed(2)}/M in`
							: 'Free in';
						desc = desc ? `[${promptPrice}] ${desc}` : `[${promptPrice}]`;
					}
					if (desc.length > 140) {
						desc = desc.substring(0, 137) + '...';
					}

					return {
						name: displayName,
						value: m.id,
						description: desc || undefined,
					};
				});

				results.sort((a: any, b: any) => {
					if (a.value === 'voyageai/rerank-3-lite') return -1;
					if (b.value === 'voyageai/rerank-3-lite') return 1;
					if (a.value === 'cohere/rerank-v3.5') return -1;
					if (b.value === 'cohere/rerank-v3.5') return 1;
					return a.name.localeCompare(b.name);
				});

				if (filter) {
					const f = filter.toLowerCase();
					return {
						results: results.filter(
							(m: any) =>
								m.name.toLowerCase().includes(f) ||
								m.value.toLowerCase().includes(f) ||
								(m.description && m.description.toLowerCase().includes(f)),
						),
					};
				}

				return { results };
			},
		},
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const credentials = await this.getCredentials<OpenRouterCredentials>('openRouterCommunityApi');
		const modelName = extractModelId(this.getNodeParameter('model', itemIndex));
		const options = (this.getNodeParameter('options', itemIndex, {}) as OpenRouterProviderOptionsInput & {
			topN?: number;
			fallbackOnError?: boolean;
			sessionId?: string;
			user?: string;
		}) || {};

		const routing = buildOpenRouterProviderObject(options, {
			supportsServiceTier: false,
			supportsMaxPrice: false,
		});

		const sessionId = sanitizeSessionId(options.sessionId, credentials.defaultSessionId);
		const { OpenRouterRerankerAdapter } = requireN8nDependency('./OpenRouterRerankerCompressor');
		const compressor = new OpenRouterRerankerAdapter(
			credentials.apiKey,
			modelName,
			credentials.siteUrl || 'https://n8n.io',
			credentials.appName || 'n8n OpenRouter Node',
			{
				baseUrl: credentials.baseUrl,
				topN: typeof options.topN === 'number' && options.topN > 0 ? options.topN : undefined,
				provider: routing.provider,
				sessionId,
				user: options.user && options.user.trim() ? options.user.trim() : undefined,
				fallbackOnError: options.fallbackOnError === true,
			},
		);

		return {
			response: getAiUtilities().logWrapper(compressor, this),
		};
	}
}
