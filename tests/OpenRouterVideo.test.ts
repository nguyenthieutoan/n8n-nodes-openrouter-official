import { mock } from 'jest-mock-extended';
import { IExecuteFunctions } from 'n8n-workflow';
import { OpenRouterVideo } from '../nodes/OpenRouterVideo/OpenRouterVideo.node';

describe('OpenRouterVideo', () => {
	let node: OpenRouterVideo;

	beforeEach(() => {
		node = new OpenRouterVideo();
	});

	function createMockExecuteFunctions() {
		const mockExecuteFunctions = mock<IExecuteFunctions>();
		mockExecuteFunctions.helpers = {
			request: jest.fn(),
			prepareBinaryData: jest.fn().mockResolvedValue('mock-video-binary'),
			assertBinaryData: jest.fn().mockReturnValue({ mimeType: 'image/png' }),
			getBinaryDataBuffer: jest.fn().mockResolvedValue(Buffer.from('mock-frame-bytes')),
		} as any;
		mockExecuteFunctions.getInputData.mockReturnValue([{ json: {} }]);
		mockExecuteFunctions.getCredentials.mockResolvedValue({
			apiKey: 'mock-openrouter-key',
			siteUrl: 'https://test.io',
			appName: 'TestApp',
		});
		mockExecuteFunctions.getNode.mockReturnValue({ name: 'OpenRouter Video' } as any);
		mockExecuteFunctions.continueOnFail.mockReturnValue(false);
		return mockExecuteFunctions;
	}

	it('should be instantiable', () => {
		expect(node).toBeInstanceOf(OpenRouterVideo);
	});

	it('should have correct displayName', () => {
		expect(node.description.displayName).toBe('OpenRouter Video Studio');
	});

	it('should have correct internal name', () => {
		expect(node.description.name).toBe('openRouterVideo');
	});

	it('should use openRouterCommunityApi credentials', () => {
		const creds = node.description.credentials ?? [];
		expect(creds.some((c: any) => c.name === 'openRouterCommunityApi')).toBe(true);
	});

	it('should have main inputs and outputs', () => {
		expect(node.description.inputs).toContain('main');
		expect(node.description.outputs).toContain('main');
	});

	it('should expose a model resourceLocator property', () => {
		const props = node.description.properties;
		const modelProp = props.find((p: any) => p.name === 'model');
		expect(modelProp).toBeDefined();
		expect(modelProp?.type).toBe('resourceLocator');
	});

	it('should expose a prompt string property', () => {
		const props = node.description.properties;
		const promptProp = props.find((p: any) => p.name === 'prompt');
		expect(promptProp).toBeDefined();
		expect(promptProp?.type).toBe('string');
	});

	it('should expose enableImageToVideo boolean', () => {
		const props = node.description.properties;
		const p = props.find((p: any) => p.name === 'enableImageToVideo');
		expect(p).toBeDefined();
		expect(p?.type).toBe('boolean');
		expect(p?.default).toBe(false);
	});

	it('should expose videoOptions collection with expected sub-options and uppercase 4K resolution', () => {
		const props = node.description.properties;
		const p = props.find((p: any) => p.name === 'videoOptions') as any;
		expect(p).toBeDefined();
		expect(p?.type).toBe('collection');
		const optionNames = (p?.options ?? []).map((o: any) => o.name);
		expect(optionNames).toContain('aspectRatio');
		expect(optionNames).toContain('resolution');
		expect(optionNames).toContain('duration');
		expect(optionNames).toContain('generateAudio');
		expect(optionNames).toContain('seed');
		expect(optionNames).toContain('downloadVideo');
		expect(optionNames).toContain('pollTimeoutSecs');
		expect(optionNames).toContain('waitForCompletion');
		expect(optionNames).toContain('callbackUrl');
		expect(optionNames).toContain('providerEndpoint');

		const resOpt = p.options.find((o: any) => o.name === 'resolution');
		expect(resOpt.options.some((o: any) => o.value === '4K')).toBe(true);
		expect(resOpt.options.some((o: any) => o.value === '4k')).toBe(false);
	});

	it('should implement searchModels listSearch method', () => {
		expect(node.methods?.listSearch?.searchModels).toBeInstanceOf(Function);
	});

	it('should implement execute method', () => {
		expect(node.execute).toBeInstanceOf(Function);
	});

	it('should send official frame_type, input_references, uppercase 4K, callback_url, and video provider routing', async () => {
		const mockExec = createMockExecuteFunctions();
		mockExec.getNodeParameter.mockImplementation((paramName: string) => {
			if (paramName === 'model') return { mode: 'list', value: 'alibaba/wan-3.0' };
			if (paramName === 'prompt') return 'A cinematic pan through a misty forest';
			if (paramName === 'enableImageToVideo') return true;
			if (paramName === 'frameImages') {
				return {
					frames: [
						{ imageSource: 'url', imageUrl: 'https://example.com/start.png', frameRole: 'first' },
						{ imageSource: 'url', imageUrl: 'https://example.com/end.png', frameRole: 'last' },
						{ imageSource: 'url', imageUrl: 'https://example.com/style.png', frameRole: 'reference' },
					],
				};
			}
			if (paramName === 'videoOptions') {
				return {
					resolution: '4k', // legacy lowercase normalized to 4K
					waitForCompletion: false,
					callbackUrl: 'https://hooks.example.com/video-done',
					customProvidersOnly: 'alibaba',
					dataCollection: 'deny',
					sessionId: 'vid-sess-1',
					user: 'user-7',
				};
			}
			return undefined;
		});

		(mockExec.helpers.request as jest.Mock).mockResolvedValue({
			id: 'vid-job-123',
			polling_url: 'https://openrouter.ai/api/v1/videos/vid-job-123',
			status: 'pending',
		});

		const result = await node.execute.call(mockExec);

		expect(result[0][0].json).toEqual(
			expect.objectContaining({
				jobId: 'vid-job-123',
				pollingUrl: 'https://openrouter.ai/api/v1/videos/vid-job-123',
				status: 'pending',
			}),
		);

		const sentCall = (mockExec.helpers.request as jest.Mock).mock.calls[0][0];
		expect(sentCall.url).toBe('https://openrouter.ai/api/v1/videos');
		expect(sentCall.body).toEqual({
			model: 'alibaba/wan-3.0',
			prompt: 'A cinematic pan through a misty forest',
			resolution: '4K',
			callback_url: 'https://hooks.example.com/video-done',
			provider: {
				only: ['alibaba'],
				data_collection: 'deny',
			},
			session_id: 'vid-sess-1',
			user: 'user-7',
			frame_images: [
				{
					type: 'image_url',
					image_url: { url: 'https://example.com/start.png' },
					frame_type: 'first_frame',
				},
				{
					type: 'image_url',
					image_url: { url: 'https://example.com/end.png' },
					frame_type: 'last_frame',
				},
			],
			input_references: [
				{
					type: 'image_url',
					image_url: { url: 'https://example.com/style.png' },
				},
			],
		});
	});

	it('should download video from unsigned_urls with Authorization header and fail cleanly on expired status', async () => {
		jest.useFakeTimers();
		try {
			const mockExec = createMockExecuteFunctions();
			mockExec.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'model') return 'google/veo-3.1';
				if (paramName === 'prompt') return 'Ocean waves';
				if (paramName === 'enableImageToVideo') return false;
				if (paramName === 'videoOptions') return { waitForCompletion: true, downloadVideo: true };
				return undefined;
			});

			(mockExec.helpers.request as jest.Mock)
				.mockResolvedValueOnce({
					id: 'vid-ok-1',
					polling_url: 'https://openrouter.ai/api/v1/videos/vid-ok-1',
					status: 'pending',
				})
				.mockResolvedValueOnce({
					id: 'vid-ok-1',
					generation_id: 'gen-vid-1',
					status: 'completed',
					unsigned_urls: ['https://openrouter.ai/api/v1/videos/vid-ok-1/content?index=0'],
					usage: { cost: 0.25 },
				})
				.mockResolvedValueOnce(Buffer.from('mp4-video-bytes'));

			const execPromise = node.execute.call(mockExec);
			await jest.advanceTimersByTimeAsync(4500);
			const result = await execPromise;

			expect(result[0][0].json.videoUrl).toBe('https://openrouter.ai/api/v1/videos/vid-ok-1/content?index=0');
			expect(result[0][0].binary?.data).toBe('mock-video-binary');

			// 3rd call downloads unsigned_urls entry with Authorization header because origin matches
			const downloadCall = (mockExec.helpers.request as jest.Mock).mock.calls[2][0];
			expect(downloadCall.url).toBe('https://openrouter.ai/api/v1/videos/vid-ok-1/content?index=0');
			expect(downloadCall.headers?.Authorization).toBe('Bearer mock-openrouter-key');

			// Now verify 'expired' terminates polling immediately
			const mockExpired = createMockExecuteFunctions();
			mockExpired.continueOnFail.mockReturnValue(true);
			mockExpired.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'model') return 'google/veo-3.1';
				if (paramName === 'prompt') return 'Expired job';
				if (paramName === 'enableImageToVideo') return false;
				if (paramName === 'videoOptions') return { waitForCompletion: true };
				return undefined;
			});
			(mockExpired.helpers.request as jest.Mock)
				.mockResolvedValueOnce({ id: 'vid-exp-1', status: 'pending' })
				.mockResolvedValueOnce({ id: 'vid-exp-1', status: 'expired', error: 'Job expired' });

			const expPromise = node.execute.call(mockExpired);
			await jest.advanceTimersByTimeAsync(4500);
			const expResult = await expPromise;
			expect(expResult[0][0].json.error).toContain('Video generation expired');
		} finally {
			jest.useRealTimers();
		}
	});
});
