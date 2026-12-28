import {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	NodeApiError,
} from 'n8n-workflow';
import {
	buildOpenRouterHeaders,
	buildOpenRouterProviderObject,
	extractModelId,
	loadOpenRouterModelEndpoints,
	normalizeOpenRouterBaseUrl,
	sanitizeSessionId,
	type OpenRouterCredentials,
} from '../shared/openRouterHelpers';

const POLL_INTERVAL_MS = 4000;
const MAX_POLL_ATTEMPTS = 150; // ~10 minutes max

function getOriginSafe(urlStr: string): string {
	try {
		return new URL(urlStr).origin;
	} catch {
		return '';
	}
}

function sanitizeUrl(rawUrl: string): string {
	return rawUrl
		.trim()
		.replace(/^[<"'\(\[]+|[>"'\)\]]+$/g, '')
		.replace(/["']/g, '')
		.trim();
}

export class OpenRouterVideo implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OpenRouter Video Studio',
		name: 'openRouterVideo',
		icon: { light: 'file:openrouter.svg', dark: 'file:openrouter.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{typeof $parameter["model"] === "object" ? ($parameter["model"].value || "") : $parameter["model"]}}',
		description:
			'Generate videos from text prompts or images using OpenRouter Video models (Wan, Veo, Kling, Hailuo, Seedance, and more). Supports Image-to-Video, resolution, duration, aspect ratio, and audio generation.',
		defaults: {
			name: 'OpenRouter Video',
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
			// ─── Model ───────────────────────────────────────────────────────
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				description:
					'Choose an OpenRouter video generation model from the list, or enter a custom model ID',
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
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'wan-ai/wan2.1-t2v-turbo',
					},
				],
			},

			// ─── Prompt ───────────────────────────────────────────────────────
			{
				displayName: 'Prompt',
				name: 'prompt',
				type: 'string',
				typeOptions: {
					rows: 5,
				},
				default: '',
				required: true,
				description: 'Text description of the video to generate',
				placeholder:
					'A serene mountain landscape at golden hour, cinematic, 4K, smooth camera pan',
			},

			// ─── Image-to-Video ───────────────────────────────────────────────
			{
				displayName: 'Image-to-Video (Frame Reference)',
				name: 'enableImageToVideo',
				type: 'boolean',
				default: false,
				description:
					'Whether to use one or more image references as starting/ending frames for the generated video',
			},
			{
				displayName: 'Frame Images',
				name: 'frameImages',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
					sortable: true,
				},
				placeholder: 'Add Frame Image',
				default: { frames: [] },
				description:
					'Reference images used as frame anchors (e.g., first frame, last frame). Order matters.',
				displayOptions: {
					show: {
						enableImageToVideo: [true],
					},
				},
				options: [
					{
						displayName: 'Frame',
						name: 'frames',
						values: [
							{
								displayName: 'Image Source',
								name: 'imageSource',
								type: 'options',
								options: [
									{
										name: 'Binary Data (From Incoming Item)',
										value: 'binary',
										description: 'Use an image file from previous nodes',
									},
									{
										name: 'Image URL',
										value: 'url',
										description: 'Provide a direct public image URL',
									},
								],
								default: 'url',
								description: 'Where the frame image comes from',
							},
							{
								displayName: 'Binary Property Name',
								name: 'binaryPropertyName',
								type: 'string',
								default: 'data',
								description: 'Name of the binary property containing the frame image',
								displayOptions: {
									show: {
										imageSource: ['binary'],
									},
								},
							},
							{
								displayName: 'Image URL',
								name: 'imageUrl',
								type: 'string',
								default: '',
								placeholder: 'https://example.com/frame.jpg',
								description: 'Direct public URL to the frame image',
								displayOptions: {
									show: {
										imageSource: ['url'],
									},
								},
							},
							{
								displayName: 'Frame Role',
								name: 'frameRole',
								type: 'options',
								options: [
									{
										name: 'First Frame (Start)',
										value: 'first',
										description: 'Use this image as the opening frame of the video',
									},
									{
										name: 'Last Frame (End)',
										value: 'last',
										description: 'Use this image as the final frame of the video',
									},
									{
										name: 'Reference (Style/Subject)',
										value: 'reference',
										description: 'Use this image as a visual reference only',
									},
								],
								default: 'first',
								description: 'How this image is used in the video generation',
							},
						],
					},
				],
			},

			// ─── Video Options (Collection) ───────────────────────────────────
			{
				displayName: 'Video Options',
				name: 'videoOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Aspect Ratio',
						name: 'aspectRatio',
						type: 'options',
						options: [
							{ name: '16:9 (Landscape / YouTube)', value: '16:9' },
							{ name: '9:16 (Portrait / Reels & TikTok)', value: '9:16' },
							{ name: '1:1 (Square)', value: '1:1' },
							{ name: '4:3 (Classic TV)', value: '4:3' },
							{ name: '3:4 (Portrait Photo)', value: '3:4' },
							{ name: '3:2 (Photography Landscape)', value: '3:2' },
							{ name: '2:3 (Photography Portrait)', value: '2:3' },
							{ name: '21:9 (Cinematic Ultrawide)', value: '21:9' },
							{ name: '9:21 (Ultra-Tall)', value: '9:21' },
						],
						default: '16:9',
						description: 'Video aspect ratio (not all models support all ratios)',
					},
					{
						displayName: 'Resolution',
						name: 'resolution',
						type: 'options',
						options: [
							{ name: '480p', value: '480p' },
							{ name: '720p (HD)', value: '720p' },
							{ name: '768p', value: '768p' },
							{ name: '1080p (Full HD)', value: '1080p' },
							{ name: '1K', value: '1K' },
							{ name: '2K', value: '2K' },
							{ name: '4K (Ultra HD)', value: '4K' },
						],
						default: '720p',
						description: 'Output video resolution (model-dependent)',
					},
					{
						displayName: 'Explicit Size (WIDTHxHEIGHT)',
						name: 'size',
						type: 'string',
						default: '',
						placeholder: '1280x720',
						description: 'Optional exact pixel dimensions in WIDTHxHEIGHT format (interchangeable with resolution + aspect ratio)',
					},
					{
						displayName: 'Duration (Seconds)',
						name: 'duration',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 60,
							numberPrecision: 0,
						},
						default: 5,
						description: 'Desired video length in seconds (1–60, model-dependent)',
					},
					{
						displayName: 'Generate Audio',
						name: 'generateAudio',
						type: 'boolean',
						default: false,
						description:
							'Whether to generate ambient audio or sound effects alongside the video (model-dependent)',
					},
					{
						displayName: 'Seed',
						name: 'seed',
						type: 'number',
						typeOptions: {
							numberPrecision: 0,
						},
						default: 0,
						description:
							'Fixed seed for reproducible results. Use 0 to let the model choose randomly.',
					},
					{
						displayName: 'Output Binary Property',
						name: 'outputBinaryPropertyName',
						type: 'string',
						default: 'data',
						description: 'Name of the binary property in which to store the downloaded video',
					},
					{
						displayName: 'Download Video',
						name: 'downloadVideo',
						type: 'boolean',
						default: true,
						description:
							'Whether to download the generated video as binary data. When false, only the video URL is returned.',
					},
					{
						displayName: 'Poll Timeout (Seconds)',
						name: 'pollTimeoutSecs',
						type: 'number',
						typeOptions: {
							minValue: 30,
							maxValue: 600,
							numberPrecision: 0,
						},
						default: 300,
						description: 'Maximum time to wait for video generation to complete (30–600 seconds)',
					},
					{
						displayName: 'Wait for Completion',
						name: 'waitForCompletion',
						type: 'boolean',
						default: true,
						description:
							'Whether to wait and poll until the video finishes generating. When false, the node returns the job ID immediately after submission.',
					},
					{
						displayName: 'Webhook Callback URL',
						name: 'callbackUrl',
						type: 'string',
						default: '',
						placeholder: 'https://your-server.com/webhooks/openrouter-video',
						description:
							'Optional HTTPS URL to receive a webhook notification when the video job reaches a terminal state',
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
						description: 'Select a specific provider endpoint for this video model, or leave on Default / Auto',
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
						description: 'Additional preferred provider endpoints for this video model in priority order',
					},
					{
						displayName: 'Provider Endpoint Mode',
						name: 'providerPinningMode',
						type: 'options',
						options: [
							{
								name: 'Prefer First (provider.order)',
								value: 'prefer_order',
								description: 'Prefer the selected provider first during endpoint selection',
							},
							{
								name: 'Strict Lock Only (provider.only)',
								value: 'strict_only',
								description: 'Restrict job submission strictly to the selected provider',
							},
						],
						default: 'prefer_order',
						description: "How 'providerEndpoint' should be applied by OpenRouter video routing",
					},
					{
						displayName: 'Custom Provider Order',
						name: 'customProviderOrder',
						type: 'string',
						default: '',
						placeholder: 'minimax, alibaba',
						description: 'Comma-separated list of provider slugs to prefer in order',
					},
					{
						displayName: 'Only Allow Providers',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'minimax',
						description: 'Comma-separated allowlist of provider slugs permitted to serve the video job',
					},
					{
						displayName: 'Ignore Providers',
						name: 'customProvidersIgnore',
						type: 'string',
						default: '',
						placeholder: 'provider-slug',
						description: 'Comma-separated list of provider slugs to exclude from video routing',
					},
					{
						displayName: 'Data Collection Policy',
						name: 'dataCollection',
						type: 'options',
						options: [
							{ name: 'Default (Account Setting)', value: 'default' },
							{ name: 'Allow', value: 'allow' },
							{ name: 'Deny (Exclude Training Endpoints)', value: 'deny' },
						],
						default: 'default',
						description: 'Exclude video endpoints that train on user data when set to Deny',
					},
					{
						displayName: 'Session ID',
						name: 'sessionId',
						type: 'string',
						default: '',
						placeholder: 'video-campaign-1',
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
			async searchModels(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				try {
					const credentials = (await this.getCredentials('openRouterCommunityApi')) as Partial<OpenRouterCredentials>;
					const baseUrl = normalizeOpenRouterBaseUrl(credentials?.baseUrl);

					const response = await this.helpers.request({
						method: 'GET',
						url: `${baseUrl}/models?output_modalities=video`,
						headers: {
							Authorization: `Bearer ${credentials.apiKey}`,
						},
						json: true,
					});

					const models = response.data || [];
					let results = models.map((m: any) => ({
						name: m.id.startsWith('~') ? m.id.substring(1) : m.id,
						value: m.id,
						description: m.description || '',
					}));

					results.sort((a: any, b: any) => a.name.localeCompare(b.name));

					if (filter) {
						const f = filter.toLowerCase();
						results = results.filter(
							(m: any) => m.name.toLowerCase().includes(f) || m.value.toLowerCase().includes(f),
						);
					}

					return { results };
				} catch {
					return { results: [] };
				}
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials<OpenRouterCredentials>('openRouterCommunityApi');
		const baseUrl = normalizeOpenRouterBaseUrl(credentials.baseUrl);
		const apiOrigin = getOriginSafe(baseUrl);

		for (let i = 0; i < items.length; i++) {
			try {
				// ─── Resolve model ─────────────────────────────────────────
				const model = extractModelId(this.getNodeParameter('model', i));
				const prompt = this.getNodeParameter('prompt', i) as string;
				const enableImageToVideo = this.getNodeParameter('enableImageToVideo', i, false) as boolean;
				const videoOptions = (this.getNodeParameter('videoOptions', i, {}) as any) || {};

				// ─── Build request body ────────────────────────────────────
				const body: any = {
					model,
					prompt,
				};

				// Optional params — only send when user explicitly overrides defaults
				if (videoOptions.aspectRatio && videoOptions.aspectRatio !== '16:9') {
					body.aspect_ratio = videoOptions.aspectRatio;
				}
				if (videoOptions.resolution && videoOptions.resolution !== '720p') {
					const rawRes = String(videoOptions.resolution);
					body.resolution = rawRes.toLowerCase() === '4k' ? '4K' : rawRes;
				}
				if (videoOptions.size && typeof videoOptions.size === 'string' && videoOptions.size.trim()) {
					body.size = videoOptions.size.trim();
				}
				if (videoOptions.duration && videoOptions.duration !== 5) {
					body.duration = videoOptions.duration;
				}
				if (videoOptions.generateAudio === true) {
					body.generate_audio = true;
				}
				if (videoOptions.seed && videoOptions.seed !== 0) {
					body.seed = videoOptions.seed;
				}
				if (videoOptions.callbackUrl && typeof videoOptions.callbackUrl === 'string' && videoOptions.callbackUrl.trim()) {
					body.callback_url = sanitizeUrl(videoOptions.callbackUrl);
				}

				// Video routing supports order / only / ignore / data_collection (no sort, no zdr, no allow_fallbacks)
				const routing = buildOpenRouterProviderObject(
					{
						providerEndpoint: videoOptions.providerEndpoint,
						fallbackProviders: videoOptions.fallbackProviders,
						providerPinningMode: videoOptions.providerPinningMode,
						customProviderOrder: videoOptions.customProviderOrder,
						customProvidersOnly: videoOptions.customProvidersOnly,
						customProvidersIgnore: videoOptions.customProvidersIgnore,
						dataCollection: videoOptions.dataCollection,
					},
					{
						supportsSort: false,
						supportsZdr: false,
						supportsServiceTier: false,
						supportsMaxPrice: false,
					},
				);
				if (routing.provider) {
					delete routing.provider.allow_fallbacks;
					if (Object.keys(routing.provider).length > 0) {
						body.provider = routing.provider;
					}
				}

				const sessionId = sanitizeSessionId(videoOptions.sessionId, credentials.defaultSessionId);
				if (sessionId) {
					body.session_id = sessionId;
				}
				if (videoOptions.user && typeof videoOptions.user === 'string' && videoOptions.user.trim()) {
					body.user = videoOptions.user.trim();
				}

				// ─── Frame images (frame_images) & Style/Subject References (input_references) ───
				if (enableImageToVideo) {
					const frameImagesParam = this.getNodeParameter('frameImages', i, {
						frames: [],
					}) as any;
					const frames: any[] = frameImagesParam?.frames || [];

					if (frames.length > 0) {
						const frameRefs: any[] = [];
						const inputReferences: any[] = [];

						for (const frame of frames) {
							let imageData: string | null = null;
							let imageUrl: string | null = null;

							if (frame.imageSource === 'binary') {
								const binaryProp = frame.binaryPropertyName || 'data';
								const binaryMeta = this.helpers.assertBinaryData(i, binaryProp);
								const binaryBuffer = await this.helpers.getBinaryDataBuffer(i, binaryProp);
								const mimeType = binaryMeta.mimeType || 'image/jpeg';
								imageData = `data:${mimeType};base64,${binaryBuffer.toString('base64')}`;
							} else {
								const rawUrl = frame.imageUrl || '';
								imageUrl = sanitizeUrl(rawUrl);
							}

							const finalUrl = imageData || imageUrl;
							if (!finalUrl) continue;

							const role = frame.frameRole || 'first';
							if (role === 'reference') {
								inputReferences.push({
									type: 'image_url',
									image_url: { url: finalUrl },
								});
							} else {
								const frameType = role === 'last' || role === 'last_frame' ? 'last_frame' : 'first_frame';
								frameRefs.push({
									type: 'image_url',
									image_url: { url: finalUrl },
									frame_type: frameType,
								});
							}
						}

						if (frameRefs.length > 0) {
							body.frame_images = frameRefs;
						}
						if (inputReferences.length > 0) {
							body.input_references = inputReferences;
						}
					}
				}

				const submitHeaders = buildOpenRouterHeaders(credentials, {
					defaultTitle: 'n8n OpenRouter Video Studio',
					sessionId,
					contentTypeJson: true,
				});
				const pollHeaders = buildOpenRouterHeaders(credentials, {
					defaultTitle: 'n8n OpenRouter Video Studio',
					sessionId,
				});

				// ─── Submit video generation job ──────────────────────────
				const submitResponse = await this.helpers.request({
					method: 'POST',
					url: `${baseUrl}/videos`,
					headers: submitHeaders,
					body,
					json: true,
				});

				const jobId: string = submitResponse?.id || submitResponse?.jobId;
				if (!jobId) {
					throw new Error(
						`Video API did not return a job ID. Response: ${JSON.stringify(submitResponse)}`,
					);
				}

				const rawPollingUrl = typeof submitResponse?.polling_url === 'string' ? submitResponse.polling_url : '';
				const pollingUrl =
					rawPollingUrl && apiOrigin && getOriginSafe(rawPollingUrl) === apiOrigin
						? rawPollingUrl
						: `${baseUrl}/videos/${jobId}`;

				if (videoOptions.waitForCompletion === false) {
					returnData.push({
						json: {
							jobId,
							pollingUrl,
							model,
							prompt,
							status: submitResponse?.status || 'submitted',
							message: `Video generation submitted. You can check the status via GET ${pollingUrl}`,
						},
						pairedItem: { item: i },
					});
					continue;
				}

				// ─── Poll for completion ───────────────────────────────────
				const maxWaitMs = (videoOptions.pollTimeoutSecs || 300) * 1000;
				const startTime = Date.now();
				let pollResult: any = null;
				let attempts = 0;

				while (attempts < MAX_POLL_ATTEMPTS) {
					if (Date.now() - startTime > maxWaitMs) {
						// Return job info instead of throwing — user can resume with the jobId
						returnData.push({
							json: {
								jobId,
								pollingUrl,
								model,
								prompt,
								status: 'timeout',
								videoUrl: '',
								message: `Video generation timed out after ${videoOptions.pollTimeoutSecs || 300}s. Use the jobId to check status via GET ${pollingUrl}`,
								pollAttempts: attempts,
							},
							pairedItem: { item: i },
						});
						break;
					}

					await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
					attempts++;

					const statusResponse = await this.helpers.request({
						method: 'GET',
						url: pollingUrl,
						headers: pollHeaders,
						json: true,
					});

					const status: string = (statusResponse?.status || '').toLowerCase();

					if (status === 'completed' || status === 'succeeded' || status === 'success') {
						pollResult = statusResponse;
						break;
					} else if (
						status === 'failed' ||
						status === 'error' ||
						status === 'cancelled' ||
						status === 'expired'
					) {
						throw new Error(
							`Video generation ${status}. Job ID: ${jobId}. Error: ${statusResponse?.error || JSON.stringify(statusResponse)}`,
						);
					}
					// else: 'pending', 'in_progress', 'processing', 'queued' → continue polling
				}

				if (!pollResult) {
					// Timed out — timeout item was already pushed inside the loop
					continue;
				}

				// ─── Extract video URLs (supports OpenRouter v1 unsigned_urls & signed urls) ───
				const unsignedUrl: string = Array.isArray(pollResult.unsigned_urls)
					? pollResult.unsigned_urls[0] || ''
					: '';
				const signedUrl: string = Array.isArray(pollResult.urls) ? pollResult.urls[0] || '' : '';
				const legacyUrl: string =
					pollResult.url ||
					pollResult.video_url ||
					pollResult?.data?.[0]?.url ||
					pollResult?.output?.url ||
					'';

				const videoUrl: string = signedUrl || unsignedUrl || legacyUrl;
				const downloadTargetUrl: string =
					unsignedUrl || signedUrl || legacyUrl || `${baseUrl}/videos/${jobId}/content`;

				// ─── Optionally download video as binary ───────────────────
				const shouldDownload = videoOptions.downloadVideo !== false;
				const outBinaryProp = videoOptions.outputBinaryPropertyName || 'data';

				const jsonResult: any = {
					jobId,
					generationId: pollResult.generation_id,
					model,
					prompt,
					videoUrl,
					unsignedUrls: pollResult.unsigned_urls,
					signedUrls: pollResult.urls,
					status: pollResult.status,
					duration: pollResult.duration || videoOptions.duration,
					aspectRatio: pollResult.aspect_ratio || videoOptions.aspectRatio,
					resolution: pollResult.resolution || videoOptions.resolution,
					hasAudio: pollResult.has_audio ?? videoOptions.generateAudio,
					seed: pollResult.seed || videoOptions.seed,
					pollAttempts: attempts,
					usage: pollResult.usage,
				};

				if (shouldDownload && downloadTargetUrl) {
					const downloadReq: any = {
						method: 'GET',
						url: downloadTargetUrl,
						encoding: null,
					};
					// Only send OpenRouter API key to the configured OpenRouter API origin
					if (apiOrigin && getOriginSafe(downloadTargetUrl) === apiOrigin) {
						downloadReq.headers = pollHeaders;
					}

					const videoBuffer = (await this.helpers.request(downloadReq)) as Buffer;

					let ext = 'mp4';
					try {
						const urlPath = new URL(downloadTargetUrl).pathname;
						if (urlPath.endsWith('.webm')) ext = 'webm';
						else if (urlPath.endsWith('.mov')) ext = 'mov';
					} catch { /* keep default mp4 */ }
					const mimeType = ext === 'webm' ? 'video/webm' : 'video/mp4';
					const fileName = `video_${jobId}.${ext}`;
					const binaryData = await this.helpers.prepareBinaryData(
						videoBuffer,
						fileName,
						mimeType,
					);

					returnData.push({
						json: jsonResult,
						binary: {
							[outBinaryProp]: binaryData,
						},
						pairedItem: { item: i },
					});
				} else {
					returnData.push({
						json: jsonResult,
						pairedItem: { item: i },
					});
				}
			} catch (error: any) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: error.message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeApiError(this.getNode(), error);
			}
		}

		return [returnData];
	}
}
