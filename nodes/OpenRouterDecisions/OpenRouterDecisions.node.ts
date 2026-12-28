import {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	NodeOperationError,
} from 'n8n-workflow';
import {
	buildOpenRouterHeaders,
	buildOpenRouterProviderObject,
	loadOpenRouterModelEndpoints,
	normalizeOpenRouterBaseUrl,
	sanitizeSessionId,
	type OpenRouterCredentials,
	type OpenRouterProviderOptionsInput,
} from '../shared/openRouterHelpers';

export class OpenRouterDecisions implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenRouter Decisions (System One)',
		name: 'openRouterDecisions',
		icon: { light: 'file:openrouter.svg', dark: 'file:openrouter.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle:
			'={{typeof $parameter["model"] === "object" ? ($parameter["model"]["value"] || "") : ($parameter["model"] || ($parameter["modelSelect"] === "custom" ? $parameter["customModel"] : $parameter["modelSelect"]) || "")}}',
		description:
			'Make fast, typed, and probabilistic decisions (Choice, Noul, Score) using System One models (LiquidAI, Together, TypeSafe Jev, etc.) on OpenRouter',
		defaults: {
			name: 'OpenRouter Decisions',
		},
		inputs: ['main'],
		outputs: ['main'],
		credentials: [
			{
				name: 'openRouterCommunityApi',
				required: true,
			},
		],
		properties: [
			// 1. Model Selection (Dynamic discovery via https://openrouter.ai/api/v1/models?output_modalities=decisions)
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'typesafe/jev-1.13' },
				required: true,
				description:
					'Choose from the live list of OpenRouter decision models, or specify an ID. System One models make fast, typed, and probabilistic decisions with zero output token cost.',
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
						placeholder: 'typesafe/jev-1.13',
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

			// 2. Application State (Context to evaluate)
			{
				displayName: 'State Mode',
				name: 'stateMode',
				type: 'options',
				options: [
					{
						name: 'Current Item Data ($json)',
						value: 'currentItem',
						description: 'Use the entire incoming item JSON object as application state',
					},
					{
						name: 'Visual Field Builder',
						value: 'fieldBuilder',
						description: 'Construct application state as key-value fields visually',
					},
					{
						name: 'JSON Object',
						value: 'json',
						description: 'Provide state as a structured JSON object or expression',
					},
					{
						name: 'Plain Text String',
						value: 'string',
						description: 'Provide state as a raw text string',
					},
				],
				default: 'currentItem',
				description: 'How to supply the application state to evaluate (up to 32,000 tokens)',
			},
			{
				displayName: 'State Fields',
				name: 'stateFields',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				default: {},
				description: 'Define key-value pairs representing the application state',
				displayOptions: {
					show: {
						stateMode: ['fieldBuilder'],
					},
				},
				options: [
					{
						name: 'field',
						displayName: 'Field',
						values: [
							{
								displayName: 'Key',
								name: 'key',
								type: 'string',
								default: '',
								placeholder: 'ticket',
								description: 'Property name for this piece of state',
								required: true,
							},
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
								placeholder: 'My checkout page shows a blank screen after I click Pay.',
								description: 'Property value for this piece of state',
								required: true,
							},
						],
					},
				],
			},
			{
				displayName: 'State JSON',
				name: 'stateJson',
				type: 'json',
				default: '{\n  "message": "Enter content to evaluate or map variables like {{$json.text}}"\n}',
				description: 'JSON object representing the application state to evaluate',
				displayOptions: {
					show: {
						stateMode: ['json'],
					},
				},
				required: true,
			},
			{
				displayName: 'State Text',
				name: 'stateString',
				type: 'string',
				typeOptions: {
					rows: 4,
				},
				default: '',
				placeholder: 'Enter content or transcript to evaluate...',
				description: 'Text string representing the context to evaluate',
				displayOptions: {
					show: {
						stateMode: ['string'],
					},
				},
				required: true,
			},

			// 3. Questions Definition
			{
				displayName: 'Questions Input Mode',
				name: 'questionMode',
				type: 'options',
				options: [
					{
						name: 'Visual Interactive Builder (Recommended)',
						value: 'builder',
						description: 'Define Choice, Noul, and Score questions using structured form fields',
					},
					{
						name: 'Raw JSON Mode',
						value: 'json',
						description: 'Supply the complete questions object directly via JSON or expression',
					},
				],
				default: 'builder',
				description: 'How you want to define questions for this decision request',
			},
			{
				displayName: 'Questions Builder',
				name: 'questionsBuilder',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				default: {},
				description: "Add one or more independent questions evaluated in parallel against the 'state'",
				displayOptions: {
					show: {
						questionMode: ['builder'],
					},
				},
				options: [
					{
						name: 'question',
						displayName: 'Question',
						values: [
							{
								displayName: 'Question Key (Name)',
								name: 'name',
								type: 'string',
								default: '',
								placeholder: 'is_bug',
								description: 'Unique identifier key for this question (e.g. is_bug, team, urgency)',
								required: true,
							},
							{
								displayName: 'Decision Type',
								name: 'type',
								type: 'options',
								options: [
									{
										name: 'Yes / No (Boolean - Noul)',
										value: 'noul',
										description: 'Evaluate whether a condition is True or False (returns probability 0.0 to 1.0, where >= 0.5 is Yes)',
									},
									{
										name: 'Choice (Classification - Pick 1 from List)',
										value: 'choice',
										description: 'Pick exactly 1 winning category from custom options with confidence scores',
									},
									{
										name: 'Score (Ordered Scale - e.g. Priority/Urgency)',
										value: 'score',
										description: 'Rank input on an ordered spectrum (e.g. Low to Critical) and compute a continuous weighted score',
									},
								],
								default: 'noul',
								description: 'The mathematical decision primitive to apply',
							},
							{
								displayName: 'Question / Instructions',
								name: 'instructions',
								type: 'string',
								typeOptions: {
									rows: 2,
								},
								default: '',
								placeholder: 'e.g. Does this customer inquiry require urgent escalation to a human agent?',
								description: 'The clear question, statement, or condition for the model to evaluate',
								required: true,
							},
							// Noul Criteria
							{
								displayName: 'Criterion for TRUE (Yes)',
								name: 'criteriaTrue',
								type: 'string',
								default: '',
								placeholder: 'e.g. The customer expresses anger, critical urgency, or requests a refund (Optional)',
								description: 'Explicit definition of when condition is TRUE. If left empty, automatically inferred from Instructions.',
								displayOptions: {
									show: {
										type: ['noul'],
									},
								},
							},
							{
								displayName: 'Criterion for FALSE (No)',
								name: 'criteriaFalse',
								type: 'string',
								default: '',
								placeholder: 'e.g. Standard question, feature request, or normal inquiry (Optional)',
								description: 'Explicit definition of when condition is FALSE. If left empty, automatically inferred from Instructions.',
								displayOptions: {
									show: {
										type: ['noul'],
									},
								},
							},
							// Choice Criteria
							{
								displayName: 'Options',
								name: 'choiceOptions',
								type: 'fixedCollection',
								typeOptions: {
									multipleValues: true,
								},
								default: {},
								description: 'List of alternative choices available for this question',
								displayOptions: {
									show: {
										type: ['choice'],
									},
								},
								options: [
									{
										name: 'option',
										displayName: 'Option',
										values: [
											{
												displayName: 'Option Key',
												name: 'key',
												type: 'string',
												default: '',
												placeholder: 'support',
												description: 'Key identifier returned if this option wins (e.g. sales, support, billing)',
												required: true,
											},
											{
												displayName: 'When to Choose (Description)',
												name: 'description',
												type: 'string',
												default: '',
												placeholder: 'e.g. Inquiries regarding technical bugs, error codes, or app crashes',
												description: 'Definition of conditions under which this option should be selected',
												required: true,
											},
										],
									},
								],
							},
							// Score Criteria
							{
								displayName: 'Scale Levels (Ordered)',
								name: 'scoreLevels',
								type: 'fixedCollection',
								typeOptions: {
									multipleValues: true,
								},
								default: {},
								description: 'Ordered scale criteria (from lowest index 0 to highest index N-1)',
								displayOptions: {
									show: {
										type: ['score'],
									},
								},
								options: [
									{
										name: 'level',
										displayName: 'Scale Level',
										values: [
											{
												displayName: 'Level Description',
												name: 'description',
												type: 'string',
												default: '',
												placeholder: 'e.g. Low - can wait for the next release cycle',
												description: 'Description of this level in the ordered scale (from index 0 to N-1)',
												required: true,
											},
										],
									},
								],
							},
						],
					},
				],
			},
			{
				displayName: 'Questions JSON',
				name: 'questionsJson',
				type: 'json',
				default: '{\n  "is_bug": {\n    "type": "noul",\n    "instructions": "Is the customer reporting a software defect?",\n    "criteria": {\n      "true": "The customer describes broken or unexpected product behavior.",\n      "false": "The customer is asking a question or requesting a feature."\n    }\n  }\n}',
				description: 'JSON object defining the questions map conforming to OpenRouter Decisions schema',
				displayOptions: {
					show: {
						questionMode: ['json'],
					},
				},
				required: true,
			},

			// 4. Advanced Options
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Simplify Output',
						name: 'simplify',
						type: 'boolean',
						default: true,
						description: 'Whether to expose typed decision values ($json.decision, $json.verdict, $json.confidence) at the root level for easy use in If and Switch nodes. Defaults to true.',
					},
					{
						displayName: 'Flag Ambiguity',
						name: 'flagAmbiguity',
						type: 'boolean',
						default: false,
						description: 'Whether to automatically flag uncertain decisions when confidence is low or probability is close to 0.5 (returns isAmbiguous: true)',
					},
					{
						displayName: 'Ambiguity Confidence Threshold',
						name: 'ambiguityThreshold',
						type: 'number',
						typeOptions: {
							minValue: 0.1,
							maxValue: 0.99,
							numberStepSize: 0.05,
						},
						default: 0.6,
						description: 'Confidence score (0.10 to 0.99) below which a decision is marked as ambiguous. Default is 0.60.',
						displayOptions: {
							show: {
								flagAmbiguity: [true],
							},
						},
					},
					{
						displayName: 'Allow Fallbacks',
						name: 'allowFallbacks',
						type: 'boolean',
						default: true,
						description: 'Whether OpenRouter may automatically route to fallback providers if the primary provider encounters an outage or rate limit',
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
						description: 'Select a specific provider endpoint for this decision model. Leave on Default / Auto for automatic routing.',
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
							'Backup provider endpoints for the same decision model tried in order if the primary provider fails',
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
						displayName: 'Custom Provider Order',
						name: 'customProviderOrder',
						type: 'string',
						default: '',
						placeholder: 'typesafe, liquid',
						description: 'Comma-separated list of provider slugs to try in priority order',
					},
					{
						displayName: 'Only Allow Providers',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'typesafe',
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
						placeholder: 'e.g. user-session-1234',
						description: 'A unique identifier for grouping related requests in OpenRouter Broadcast and private logs (max 256 chars)',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						placeholder: 'e.g. user-1234',
						description: 'Stable identifier for your end-user forwarded to OpenRouter Broadcast and analytics',
					},
					{
						displayName: 'Trace ID',
						name: 'traceId',
						type: 'string',
						default: '',
						placeholder: 'e.g. trace-abc123',
						description: 'Observability trace identifier passed to OpenRouter traces (or Langfuse/Helicone)',
					},
					{
						displayName: 'Trace Name',
						name: 'traceName',
						type: 'string',
						default: '',
						placeholder: 'e.g. ticket-routing-pipeline',
						description: 'Human-readable pipeline name for grouping traces in OpenRouter dashboard',
					},
					{
						displayName: 'Custom Site URL (HTTP-Referer)',
						name: 'siteUrl',
						type: 'string',
						default: '',
						placeholder: 'https://mycompany.com',
						description: 'Your app website URL sent via HTTP-Referer header for app attribution on OpenRouter',
					},
					{
						displayName: 'Custom App Title (X-Title)',
						name: 'siteTitle',
						type: 'string',
						default: '',
						placeholder: 'Support Ticket Router',
						description: 'Your application name sent via X-Title header for app attribution on OpenRouter',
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
						url: `${baseUrl}/models?output_modalities=decisions`,
						headers,
						json: true,
					});

					if (response && Array.isArray(response.data)) {
						models = response.data;
					}
				} catch (error) {
					// Fallback to known pinned decision models if network or API request fails
					models = [
						{
							id: 'typesafe/jev-1.14',
							name: 'TypeSafe: Jev 1.14',
							description: 'Latest production System One decision model from TypeSafe',
						},
						{
							id: 'typesafe/jev-1.13',
							name: 'TypeSafe: Jev 1.13',
							description: 'Deterministic release, recommended for production decision workflows',
						},
						{
							id: '~typesafe/jev-latest',
							name: 'TypeSafe: Jev Latest',
							description: 'Automatically resolves to the latest dated Jev release snapshot',
						},
						{
							id: 'liquid/d1.2',
							name: 'LiquidAI: D1.2',
							description: 'Latest Liquid AI structured decision model served as a System One endpoint',
						},
						{
							id: 'liquid/d1',
							name: 'LiquidAI: D1',
							description: "Liquid AI's structured decision model served as a System One endpoint",
						},
						{
							id: 'cloudflare/clef-flash',
							name: 'Cloudflare: Clef Flash',
							description: 'Fast structured decision and classification model on Cloudflare',
						},
						{
							id: 'togethercomputer/tev1-4b-experimental',
							name: 'Together: Tev1 4B Experimental',
							description: 'Together AI decision model fine-tuned for structured choices',
						},
						{
							id: 'inception/mercury-decide:free',
							name: 'Inception: Mercury Decide (free)',
							description: 'Free tier structured decision model from Inception',
						},
						{
							id: 'upstage/solar-decide',
							name: 'Upstage: Solar Decide',
							description: 'Structured decision model on Solar Mini',
						},
						{
							id: 'respan/span-01',
							name: 'Respan: Span-01',
							description: 'Behavior scoring and decision model from Respan',
						},
						{
							id: 'respan/span-01-lite:free',
							name: 'Respan: Span-01 Lite (free)',
							description: 'Free tier behavior scoring model from Respan',
						},
						{
							id: 'jaredpalmer/kev-4b',
							name: 'Jared Palmer: Kev 4B',
							description: 'Small open-weight decision model served over System One contract',
						},
					];
				}

				const results = models.map((m: any) => {
					const displayName = m.name ? `${m.name} (${m.id})` : m.id;
					let desc = m.description || '';
					if (m.pricing) {
						const promptPrice = m.pricing.prompt
							? `$${(parseFloat(m.pricing.prompt) * 1000000).toFixed(2)}/M in`
							: 'Free in';
						const completionPrice =
							m.pricing.completion === '0' || !m.pricing.completion
								? 'Free out'
								: `$${(parseFloat(m.pricing.completion) * 1000000).toFixed(2)}/M out`;
						const priceTag = `[${promptPrice} | ${completionPrice}]`;
						desc = desc ? `${priceTag} ${desc}` : priceTag;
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
					if (a.value === 'typesafe/jev-1.13') return -1;
					if (b.value === 'typesafe/jev-1.13') return 1;
					if (a.value === '~typesafe/jev-latest') return -1;
					if (b.value === '~typesafe/jev-latest') return 1;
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

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials<OpenRouterCredentials>('openRouterCommunityApi');
		const baseUrl = normalizeOpenRouterBaseUrl(credentials.baseUrl);

		for (let i = 0; i < items.length; i++) {
			try {
				// 1. Resolve Model (supports resourceLocator 'model' as well as legacy 'modelSelect' / 'customModel')
				let model = '';
				try {
					const modelParam = this.getNodeParameter('model', i, '') as any;
					if (typeof modelParam === 'object' && modelParam !== null && 'value' in modelParam) {
						model = (modelParam.value || '').toString().trim();
					} else if (typeof modelParam === 'string' && modelParam.trim()) {
						model = modelParam.trim();
					}
				} catch (_) {}

				// Fallback to legacy parameters if 'model' parameter was not provided
				if (!model) {
					try {
						const modelSelect = this.getNodeParameter('modelSelect', i, '') as string;
						if (modelSelect === 'custom') {
							model = (this.getNodeParameter('customModel', i, '') as string).trim();
							if (!model) {
								throw new NodeOperationError(this.getNode(), 'Please specify a Custom Model ID', { itemIndex: i });
							}
						} else if (modelSelect) {
							model = modelSelect.trim();
						}
					} catch (e) {
						if (e instanceof NodeOperationError) throw e;
					}
				}

				if (!model) {
					model = 'typesafe/jev-1.13';
				}

				// 2. Resolve State
				const stateMode = this.getNodeParameter('stateMode', i, 'currentItem') as string;
				let state: any;

				if (stateMode === 'currentItem') {
					state = items[i].json;
					if (!state || (typeof state === 'object' && Object.keys(state).length === 0)) {
						throw new NodeOperationError(
							this.getNode(),
							'The incoming item JSON is empty. Please provide valid input data or choose another State Mode.',
							{ itemIndex: i },
						);
					}
				} else if (stateMode === 'fieldBuilder') {
					const stateFields = this.getNodeParameter('stateFields', i, {}) as {
						field?: Array<{ key: string; value: string }>;
					};
					const builtState: Record<string, string> = {};
					if (stateFields.field && Array.isArray(stateFields.field)) {
						for (const f of stateFields.field) {
							const k = (f.key || '').trim();
							if (k) {
								builtState[k] = f.value ?? '';
							}
						}
					}
					if (Object.keys(builtState).length === 0) {
						throw new NodeOperationError(
							this.getNode(),
							'Please define at least one field in State Fields',
							{ itemIndex: i },
						);
					}
					state = builtState;
				} else if (stateMode === 'json') {
					const rawJson = this.getNodeParameter('stateJson', i, {}) as any;
					if (typeof rawJson === 'string') {
						try {
							state = JSON.parse(rawJson);
						} catch (err: any) {
							throw new NodeOperationError(this.getNode(), `Invalid State JSON: ${err.message}`, { itemIndex: i });
						}
					} else if (typeof rawJson === 'object' && rawJson !== null) {
						state = rawJson;
					} else {
						throw new NodeOperationError(this.getNode(), 'State JSON must be a valid JSON object or string', { itemIndex: i });
					}
					if (!state || (typeof state === 'object' && Object.keys(state).length === 0)) {
						throw new NodeOperationError(this.getNode(), 'State JSON cannot be empty', { itemIndex: i });
					}
				} else if (stateMode === 'string') {
					state = this.getNodeParameter('stateString', i, '') as string;
					if (!state || (typeof state === 'string' && !state.trim())) {
						throw new NodeOperationError(this.getNode(), 'Please provide State Text to evaluate', { itemIndex: i });
					}
				}

				// 3. Resolve Questions
				const questionMode = this.getNodeParameter('questionMode', i, 'builder') as string;
				let questions: Record<string, any> = {};

				if (questionMode === 'json') {
					const rawQuestions = this.getNodeParameter('questionsJson', i, {}) as any;
					if (typeof rawQuestions === 'string') {
						try {
							questions = JSON.parse(rawQuestions);
						} catch (err: any) {
							throw new NodeOperationError(this.getNode(), `Invalid Questions JSON: ${err.message}`, { itemIndex: i });
						}
					} else if (typeof rawQuestions === 'object' && rawQuestions !== null) {
						questions = rawQuestions;
					} else {
						throw new NodeOperationError(this.getNode(), 'Questions JSON must be a valid JSON object or string', { itemIndex: i });
					}
				} else {
					const questionsBuilder = this.getNodeParameter('questionsBuilder', i, {}) as {
						question?: Array<{
							name: string;
							type: 'noul' | 'choice' | 'score';
							instructions: string;
							criteriaTrue?: string;
							criteriaFalse?: string;
							choiceOptions?: { option?: Array<{ key: string; description: string }> };
							scoreLevels?: { level?: Array<{ description: string }> };
						}>;
					};

					if (!questionsBuilder.question || questionsBuilder.question.length === 0) {
						throw new NodeOperationError(this.getNode(), 'Please define at least one Question in Questions Builder', { itemIndex: i });
					}

					for (const q of questionsBuilder.question) {
						const qName = (q.name || '').trim();
						if (!qName) continue;

						const qInstructions = (q.instructions || '').trim();
						if (!qInstructions) {
							throw new NodeOperationError(
								this.getNode(),
								`Please provide instructions for question '${qName}'`,
								{ itemIndex: i },
							);
						}

						if (q.type === 'noul') {
							const trueCriterion = (q.criteriaTrue || '').trim() || `The condition is met: "${qInstructions}"`;
							const falseCriterion = (q.criteriaFalse || '').trim() || `The condition is not met: "${qInstructions}"`;
							questions[qName] = {
								type: 'noul',
								instructions: qInstructions,
								criteria: {
									true: trueCriterion,
									false: falseCriterion,
								},
							};
						} else if (q.type === 'choice') {
							const criteria: Record<string, string> = {};
							const optionsList = q.choiceOptions?.option || [];
							for (const opt of optionsList) {
								const optKey = (opt.key || '').trim();
								if (optKey) {
									criteria[optKey] = opt.description ?? '';
								}
							}
							if (Object.keys(criteria).length === 0) {
								throw new NodeOperationError(
									this.getNode(),
									`Choice question '${qName}' must have at least one option defined`,
									{ itemIndex: i },
								);
							}
							questions[qName] = {
								type: 'choice',
								instructions: qInstructions,
								criteria,
							};
						} else if (q.type === 'score') {
							const levelsList = q.scoreLevels?.level || [];
							const criteria = levelsList
								.map((lvl) => (lvl.description || '').trim())
								.filter((desc) => desc.length > 0);
							if (criteria.length === 0) {
								throw new NodeOperationError(
									this.getNode(),
									`Score question '${qName}' must have at least one scale level defined`,
									{ itemIndex: i },
								);
							}
							questions[qName] = {
								type: 'score',
								instructions: qInstructions,
								criteria,
							};
						}
					}
				}

				if (Object.keys(questions).length === 0) {
					throw new NodeOperationError(this.getNode(), 'No valid questions were defined for this decision request', { itemIndex: i });
				}

				// 4. Resolve Options & Request Payload
				const options = this.getNodeParameter('options', i, {}) as OpenRouterProviderOptionsInput & {
					simplify?: boolean;
					flagAmbiguity?: boolean;
					ambiguityThreshold?: number;
					sessionId?: string;
					user?: string;
					traceId?: string;
					traceName?: string;
					siteUrl?: string;
					siteTitle?: string;
				};

				const payload: Record<string, any> = {
					model,
					state,
					questions,
				};

				const routing = buildOpenRouterProviderObject(options, {
					supportsSort: false,
					supportsServiceTier: false,
					supportsMaxPrice: false,
				});
				if (routing.provider) {
					payload.provider = routing.provider;
				}

				const sessionId = sanitizeSessionId(options.sessionId, credentials.defaultSessionId);
				if (sessionId) {
					payload.session_id = sessionId;
				}

				if (options.user && options.user.trim()) {
					payload.user = options.user.trim();
				}

				if (options.traceId || options.traceName) {
					payload.trace = {};
					if (options.traceId) payload.trace.trace_id = options.traceId;
					if (options.traceName) payload.trace.trace_name = options.traceName;
				}

				// 5. Construct Headers
				const headers = buildOpenRouterHeaders(credentials, {
					defaultTitle: 'n8n Decisions Workflow',
					siteUrlOverride: options.siteUrl,
					siteTitleOverride: options.siteTitle,
					sessionId,
					contentTypeJson: true,
				});

				// 6. Execute HTTP Request to OpenRouter Decisions v1 API
				let response = await this.helpers.request({
					method: 'POST',
					url: `${baseUrl}/decisions`,
					headers,
					body: payload,
					json: true,
				});

				if (typeof response === 'string') {
					try {
						response = JSON.parse(response);
					} catch (_) {}
				}

				if (response && response.error) {
					const errMsg = response.error.message || JSON.stringify(response.error);
					throw new NodeOperationError(this.getNode(), `OpenRouter Decisions error: ${errMsg}`, { itemIndex: i });
				}

				if (!response || !response.answers) {
					throw new NodeOperationError(this.getNode(), 'OpenRouter Decisions response is missing answers payload', { itemIndex: i });
				}

				// 7. Format Output Data
				const simplify = options.simplify !== false;
				const flagAmbiguity = options.flagAmbiguity === true;
				const threshold = options.ambiguityThreshold ?? 0.6;

				const answers = response.answers || {};
				const outputJson: Record<string, any> = { ...response };

				if (simplify) {
					const decisions: Record<string, any> = {};
					const confidences: Record<string, number> = {};
					const verdicts: Record<string, boolean> = {};
					const refusals: Record<string, string> = {};
					let isAmbiguous = false;
					const ambiguityReasons: string[] = [];

					for (const [key, answer] of Object.entries<any>(answers)) {
						if (!answer) continue;

						if (answer.type === 'refusal') {
							// Fail closed on refusals: null decision, 0 confidence, mark ambiguous and refused
							decisions[key] = null;
							confidences[key] = 0;
							const reason =
								(typeof answer.reason === 'string' && answer.reason) ||
								(typeof answer.message === 'string' && answer.message) ||
								'Model refused to evaluate this question';
							refusals[key] = reason;
							isAmbiguous = true;
							ambiguityReasons.push(`Question '${key}' was refused by the model: ${reason}`);
						} else if (answer.type === 'noul' || answer.type === 'predicate') {
							const prob = typeof answer.noul === 'number' ? answer.noul : answer.predicate;
							decisions[key] = prob;
							if (typeof prob === 'number') {
								verdicts[key] = prob >= 0.5;
								// Confidence of a binary probability is its decisive distance from 0.5 (scaled 0.0 to 1.0)
								const noulConfidence = Number((Math.abs(prob - 0.5) * 2).toFixed(4));
								confidences[key] = noulConfidence;

								if (noulConfidence < threshold) {
									isAmbiguous = true;
									ambiguityReasons.push(
										`Question '${key}' confidence (${noulConfidence.toFixed(2)}) is below threshold (${threshold}) with probability ${prob}`,
									);
								}
							}
						} else if (answer.type === 'choice') {
							decisions[key] = answer.choice;
							if (typeof answer.confidence === 'number') {
								confidences[key] = answer.confidence;
								if (answer.confidence < threshold) {
									isAmbiguous = true;
									ambiguityReasons.push(
										`Question '${key}' confidence (${answer.confidence}) is below threshold (${threshold})`,
									);
								}
							}
						} else if (answer.type === 'score') {
							decisions[key] = answer.score;
							if (typeof answer.confidence === 'number') {
								confidences[key] = answer.confidence;
								if (answer.confidence < threshold) {
									isAmbiguous = true;
									ambiguityReasons.push(
										`Question '${key}' confidence (${answer.confidence}) is below threshold (${threshold})`,
									);
								}
							}
						} else if (answer.type === 'box') {
							decisions[key] = answer.boxes ?? answer.box ?? null;
						} else if ('value' in answer) {
							// Supports Decisions v1 extract_* and multi_extract_* answers
							decisions[key] = answer.value;
							if (typeof answer.confidence === 'number') {
								confidences[key] = answer.confidence;
								if (answer.confidence < threshold) {
									isAmbiguous = true;
									ambiguityReasons.push(
										`Question '${key}' confidence (${answer.confidence}) is below threshold (${threshold})`,
									);
								}
							}
						}
					}

					outputJson.decision = decisions;
					if (Object.keys(verdicts).length > 0) {
						outputJson.verdict = verdicts;
					}
					if (Object.keys(confidences).length > 0) {
						outputJson.confidence = confidences;
					}
					if (Object.keys(refusals).length > 0) {
						outputJson.hasRefusal = true;
						outputJson.refusals = refusals;
					}

					if (flagAmbiguity) {
						outputJson.isAmbiguous = isAmbiguous;
						outputJson.ambiguityReasons = ambiguityReasons;
					}
				}

				returnData.push({
					json: outputJson,
					pairedItem: { item: i },
				});
			} catch (error: any) {
				const errorMessage =
					error.response?.body?.error?.message ||
					error.error?.message ||
					error.message ||
					String(error);

				if (this.continueOnFail()) {
					returnData.push({
						json: {
							error: errorMessage,
							statusCode: error.statusCode || error.response?.status,
						},
						pairedItem: { item: i },
					});
					continue;
				}

				if (error instanceof NodeOperationError) {
					throw error;
				}

				throw new NodeOperationError(
					this.getNode(),
					`OpenRouter Decisions error: ${errorMessage}`,
					{ itemIndex: i },
				);
			}
		}

		return [returnData];
	}
}
