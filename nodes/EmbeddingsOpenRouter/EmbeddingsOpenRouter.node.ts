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

function createEmbeddingsOpenRouterFetch(extraBody: {
	provider?: Record<string, unknown>;
	input_type?: string;
	session_id?: string;
	user?: string;
}): typeof fetch {
	return async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
		if (init && typeof init.body === 'string') {
			try {
				const parsed = JSON.parse(init.body);
				if (extraBody.provider && Object.keys(extraBody.provider).length > 0) {
					parsed.provider = extraBody.provider;
				}
				if (extraBody.input_type) {
					parsed.input_type = extraBody.input_type;
				}
				if (extraBody.session_id) {
					parsed.session_id = extraBody.session_id;
				}
				if (extraBody.user) {
					parsed.user = extraBody.user;
				}
				return fetch(url, { ...init, body: JSON.stringify(parsed) });
			} catch {
				// Fall through with original payload if body is not JSON
			}
		}
		return fetch(url, init);
	};
}

export class EmbeddingsOpenRouter implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenRouter Embeddings',
		name: 'embeddingsOpenRouter',
		icon: { light: 'file:openrouter.svg', dark: 'file:openrouter.dark.svg' },
		group: ['transform'],
		version: 1,
		description: 'Generate vector embeddings from text and images using OpenRouter',
		defaults: {
			name: 'OpenRouter Embeddings',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Embeddings'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://openrouter.ai/docs/api_reference/embeddings',
					},
				],
			},
		},
		inputs: [],
		outputs: [NodeConnectionTypes.AiEmbedding],
		outputNames: ['Embeddings'],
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
				default: { mode: 'list', value: 'openai/text-embedding-3-small' },
				required: true,
				description: 'The OpenRouter model to use for generating embeddings',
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
						placeholder: 'openai/text-embedding-3-small',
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
						displayName: 'Batch Size',
						name: 'batchSize',
						type: 'number',
						typeOptions: {
							minValue: 1,
							numberPrecision: 0,
						},
						default: 512,
						description: 'Maximum number of texts to send in a single embedding batch request',
					},
					{
						displayName: 'Dimensions',
						name: 'dimensions',
						type: 'number',
						typeOptions: {
							minValue: 0,
							numberPrecision: 0,
						},
						default: 0,
						description:
							'Output embedding vector dimensions for models supporting Matryoshka/custom dimensions (0 uses the model default)',
					},
					{
						displayName: 'Input Type',
						name: 'inputType',
						type: 'options',
						options: [
							{ name: 'Default (Omit)', value: '' },
							{ name: 'Search Query', value: 'search_query' },
							{ name: 'Search Document', value: 'search_document' },
							{ name: 'Classification', value: 'classification' },
							{ name: 'Clustering', value: 'clustering' },
						],
						default: '',
						description: 'Optional input type hint for retrieval-optimized embedding models (e.g. Voyage, Cohere)',
					},
					{
						displayName: 'Strip New Lines',
						name: 'stripNewLines',
						type: 'boolean',
						default: true,
						description: 'Whether to strip newline characters from input text before generating embeddings',
					},
					{
						displayName: 'Timeout (ms)',
						name: 'timeout',
						type: 'number',
						typeOptions: {
							minValue: 1000,
							numberPrecision: 0,
						},
						default: 60000,
						description: 'Maximum time in milliseconds to wait for an embedding response before aborting',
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
							'Select a specific provider endpoint for this embedding model. Leave on Default / Auto for OpenRouter automatic routing and failover.',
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
							'Backup provider endpoints for the same embedding model tried in order if the primary provider fails',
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
						placeholder: 'openai, azure',
						description: 'Comma-separated list of provider slugs to try in priority order',
					},
					{
						displayName: 'Only Allow Providers',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'openai, voyageai',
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
						placeholder: 'rag-indexing-session-1',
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
						url: `${baseUrl}/models?output_modalities=embeddings`,
						headers,
						json: true,
					});

					if (response && Array.isArray(response.data)) {
						models = response.data;
					}
				} catch (error) {
					// Fallback to popular embeddings models if network or API request fails
					models = [
						{
							id: 'openai/text-embedding-3-small',
							name: 'OpenAI: Text Embedding 3 Small',
							description: 'High-performance, cost-effective text embeddings model from OpenAI',
						},
						{
							id: 'openai/text-embedding-3-large',
							name: 'OpenAI: Text Embedding 3 Large',
							description: 'Most capable embedding model from OpenAI for multilingual tasks',
						},
						{
							id: 'voyageai/voyage-4',
							name: 'VoyageAI by MongoDB: voyage-4',
							description: 'General-purpose embedding model optimized for retrieval and AI search',
						},
						{
							id: 'google/gemini-embedding-2',
							name: 'Google: Gemini Embedding 2',
							description: 'Multimodal embedding model for text, images, and audio from Google',
						},
						{
							id: 'baai/bge-m3',
							name: 'BAAI: bge-m3',
							description: 'Multilingual embeddings across 100+ languages with 8k context',
						},
						{
							id: 'qwen/qwen3-embedding-8b',
							name: 'Qwen: Qwen3 Embedding 8B',
							description: 'High-accuracy text embedding and ranking model from Alibaba Cloud',
						},
						{
							id: 'liquid/lfm-2.5-embedding-350m:free',
							name: 'LiquidAI: LFM2.5-Embedding-350M (free)',
							description: 'Free tier text embedding model from Liquid AI',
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
					if (a.value === 'openai/text-embedding-3-small') return -1;
					if (b.value === 'openai/text-embedding-3-small') return 1;
					if (a.value === 'voyageai/voyage-4') return -1;
					if (b.value === 'voyageai/voyage-4') return 1;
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
			batchSize?: number;
			dimensions?: number;
			inputType?: string;
			stripNewLines?: boolean;
			timeout?: number;
			sessionId?: string;
			user?: string;
		}) || {};

		const baseURL = normalizeOpenRouterBaseUrl(credentials.baseUrl);
		const appName = credentials.appName || 'n8n OpenRouter Node';
		const sessionId = sanitizeSessionId(options.sessionId, credentials.defaultSessionId);
		const defaultHeaders: Record<string, string> = {
			'HTTP-Referer': credentials.siteUrl || 'https://n8n.io',
			'X-Title': appName,
			'X-OpenRouter-Title': appName,
		};
		if (sessionId) {
			defaultHeaders['x-session-id'] = sessionId;
		}

		const routing = buildOpenRouterProviderObject(options, {
			supportsServiceTier: false,
			supportsMaxPrice: false,
		});

		const configuration: Record<string, unknown> = {
			baseURL,
			defaultHeaders,
		};

		const inputType = options.inputType && options.inputType.trim() ? options.inputType.trim() : undefined;
		const user = options.user && options.user.trim() ? options.user.trim() : undefined;

		if (routing.provider || inputType || sessionId || user) {
			configuration.fetch = createEmbeddingsOpenRouterFetch({
				provider: routing.provider,
				input_type: inputType,
				session_id: sessionId,
				user,
			});
		}

		const embeddingsConfig: Record<string, unknown> = {
			openAIApiKey: credentials.apiKey,
			modelName,
			configuration,
		};

		if (typeof options.dimensions === 'number' && options.dimensions > 0) {
			embeddingsConfig.dimensions = options.dimensions;
		}
		if (typeof options.batchSize === 'number' && options.batchSize > 0) {
			embeddingsConfig.batchSize = options.batchSize;
		}
		if (typeof options.stripNewLines === 'boolean') {
			embeddingsConfig.stripNewLines = options.stripNewLines;
		}
		if (typeof options.timeout === 'number' && options.timeout > 0) {
			embeddingsConfig.timeout = options.timeout;
		}

		const { OpenAIEmbeddings } = requireN8nDependency('@langchain/openai');
		const embeddings = new OpenAIEmbeddings(embeddingsConfig);

		return {
			response: getAiUtilities().logWrapper(embeddings, this),
		};
	}
}
