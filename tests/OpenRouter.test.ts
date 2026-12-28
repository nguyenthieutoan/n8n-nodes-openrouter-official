import { mock } from 'jest-mock-extended';
import { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { OpenRouter, buildProviderRouting } from '../nodes/OpenRouter/OpenRouter.node';

describe('OpenRouter Node', () => {
	let node: OpenRouter;

	beforeEach(() => {
		node = new OpenRouter();
	});

	function createMockExecuteFunctions() {
		const mockExecuteFunctions = mock<IExecuteFunctions>();
		mockExecuteFunctions.helpers = {
			request: jest.fn(),
			prepareBinaryData: jest.fn().mockResolvedValue('mock-binary-data'),
		} as any;
		mockExecuteFunctions.getInputData.mockReturnValue([{ json: {} }]);
		mockExecuteFunctions.getCredentials.mockResolvedValue({ apiKey: 'mock-key', siteUrl: '', appName: '' });
		return mockExecuteFunctions;
	}

	describe('Chat / Generate Text (operation: message)', () => {
		it('should process Message successfully (Happy Path)', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'message';
				if (paramName === 'prompt') return 'Hello, who are you?';
				if (paramName === 'model') return 'anthropic/claude-3.5-sonnet';
				if (paramName === 'systemPrompt') return 'You are a helpful assistant';
				if (paramName === 'options') return { temperature: 0.5, maxTokens: 1000, topP: 0.9 };
				return undefined;
			});

			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: 'I am an AI assistant.' } }],
				usage: { total_tokens: 25 },
			});

			const result = await node.execute.call(mockExecuteFunctions);

			expect(result).toHaveLength(1);
			expect(result[0]).toHaveLength(1);
			expect(result[0][0].json).toEqual({
				choices: [{ message: { content: 'I am an AI assistant.' } }],
				usage: { total_tokens: 25 },
			});

			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'https://openrouter.ai/api/v1/chat/completions',
					body: {
						model: 'anthropic/claude-3.5-sonnet',
						messages: [
							{ role: 'system', content: 'You are a helpful assistant' },
							{ role: 'user', content: 'Hello, who are you?' },
						],
						temperature: 0.5,
						max_tokens: 1000,
						top_p: 0.9,
					},
				}),
			);
		});

		it('should throw error on API failure when continueOnFail is false', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'message';
				if (paramName === 'prompt') return 'test';
				if (paramName === 'model') return 'mock-model';
				return undefined;
			});
			mockExecuteFunctions.getNode.mockReturnValue({
				id: '1',
				name: 'OpenRouter',
				type: 'n8n-nodes-openrouter-official.OpenRouter',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			});
			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			const apiError = new Error('API Error');
			(mockExecuteFunctions.helpers.request as jest.Mock).mockRejectedValue(apiError);

			await expect(node.execute.call(mockExecuteFunctions)).rejects.toThrow();
		});

		it('should handle continueOnFail when API fails', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'message';
				if (paramName === 'prompt') return 'test';
				if (paramName === 'model') return 'mock-model';
				return undefined;
			});
			mockExecuteFunctions.continueOnFail.mockReturnValue(true);

			const apiError = new Error('API Error');
			(mockExecuteFunctions.helpers.request as jest.Mock).mockRejectedValue(apiError);

			const result = await node.execute.call(mockExecuteFunctions);

			expect(result[0][0].json).toHaveProperty('error');
			expect(result[0][0].pairedItem).toEqual({ item: 0 });
		});
	});

	describe('Analyze Content - Image URLs & Multi-Binary', () => {
		it('extractImageUrls should sanitize strings with brackets, quotes, and newlines', () => {
			const { extractImageUrls } = require('../nodes/OpenRouter/OpenRouter.node');

			expect(extractImageUrls('["https://fb.com/pic1", "https://fb.com/pic2"]')).toEqual([
				'https://fb.com/pic1',
				'https://fb.com/pic2',
			]);

			expect(extractImageUrls("['https://fb.com/pic1', 'https://fb.com/pic2']")).toEqual([
				'https://fb.com/pic1',
				'https://fb.com/pic2',
			]);

			expect(extractImageUrls(' [ https://fb.com/pic1 , \n https://fb.com/pic2 ] ')).toEqual([
				'https://fb.com/pic1',
				'https://fb.com/pic2',
			]);

			expect(extractImageUrls(['https://fb.com/pic1', 'https://fb.com/pic2'])).toEqual([
				'https://fb.com/pic1',
				'https://fb.com/pic2',
			]);

			expect(extractImageUrls('')).toEqual([]);
			expect(extractImageUrls(null)).toEqual([]);
		});

		it('should process Analyze Content with multiple Image URLs (Happy Path)', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'analyze';
				if (paramName === 'prompt') return 'Describe these 2 pictures';
				if (paramName === 'model') return 'openai/gpt-4o';
				if (paramName === 'mediaSource') return 'urls';
				if (paramName === 'imageUrls') return '["https://scontent.xx.fbcdn.net/pic1", "https://scontent.xx.fbcdn.net/pic2"]';
				return undefined;
			});

			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: 'Two beautiful pictures' } }],
			});

			const result = await node.execute.call(mockExecuteFunctions);

			expect(result[0][0].json).toEqual({
				choices: [{ message: { content: 'Two beautiful pictures' } }],
			});

			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'https://openrouter.ai/api/v1/chat/completions',
					body: {
						model: 'openai/gpt-4o',
						messages: [
							{
								role: 'user',
								content: [
									{ type: 'text', text: 'Describe these 2 pictures' },
									{ type: 'image_url', image_url: { url: 'https://scontent.xx.fbcdn.net/pic1' } },
									{ type: 'image_url', image_url: { url: 'https://scontent.xx.fbcdn.net/pic2' } },
								],
							},
						],
					},
				}),
			);
		});

		it('should process Analyze Content with Include All Binaries = true', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();
			mockExecuteFunctions.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data1: { data: 'a', mimeType: 'image/jpeg', fileName: '1.jpg' } as any,
						data2: { data: 'b', mimeType: 'image/png', fileName: '2.png' } as any,
					},
				},
			]);

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'analyze';
				if (paramName === 'prompt') return 'Analyze all binaries';
				if (paramName === 'model') return 'google/gemini-2.0-flash';
				if (paramName === 'mediaSource') return 'binary';
				if (paramName === 'allBinaries') return true;
				return undefined;
			});

			(mockExecuteFunctions.helpers.getBinaryDataBuffer as any) = jest.fn()
				.mockResolvedValueOnce(Buffer.from('binary-content-1'))
				.mockResolvedValueOnce(Buffer.from('binary-content-2'));

			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: 'Analyzed 2 files' } }],
			});

			const result = await node.execute.call(mockExecuteFunctions);

			expect(result[0][0].json).toEqual({
				choices: [{ message: { content: 'Analyzed 2 files' } }],
			});

			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					body: {
						model: 'google/gemini-2.0-flash',
						messages: [
							{
								role: 'user',
								content: [
									{ type: 'text', text: 'Analyze all binaries' },
									{
										type: 'image_url',
										image_url: { url: `data:image/jpeg;base64,${Buffer.from('binary-content-1').toString('base64')}` },
									},
									{
										type: 'image_url',
										image_url: { url: `data:image/png;base64,${Buffer.from('binary-content-2').toString('base64')}` },
									},
								],
							},
						],
					},
				}),
			);
		});

		it('should process Analyze Content with comma-separated binary properties', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();
			mockExecuteFunctions.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						img_front: { data: 'a', mimeType: 'image/jpeg' } as any,
						img_back: { data: 'b', mimeType: 'image/jpeg' } as any,
					},
				},
			]);

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'analyze';
				if (paramName === 'prompt') return 'Analyze front and back';
				if (paramName === 'model') return 'openai/gpt-4o';
				if (paramName === 'mediaSource') return 'binary';
				if (paramName === 'allBinaries') return false;
				if (paramName === 'binaryPropertyName') return 'img_front, img_back';
				return undefined;
			});

			(mockExecuteFunctions.helpers.assertBinaryData as any) = jest.fn((index, key) => ({
				data: 'mock',
				mimeType: 'image/jpeg',
			}));

			(mockExecuteFunctions.helpers.getBinaryDataBuffer as any) = jest.fn()
				.mockResolvedValueOnce(Buffer.from('front-buf'))
				.mockResolvedValueOnce(Buffer.from('back-buf'));

			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: 'Front and back valid' } }],
			});

			const result = await node.execute.call(mockExecuteFunctions);

			expect(result[0][0].json).toEqual({
				choices: [{ message: { content: 'Front and back valid' } }],
			});

			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					body: {
						model: 'openai/gpt-4o',
						messages: [
							{
								role: 'user',
								content: [
									{ type: 'text', text: 'Analyze front and back' },
									{
										type: 'image_url',
										image_url: { url: `data:image/jpeg;base64,${Buffer.from('front-buf').toString('base64')}` },
									},
									{
										type: 'image_url',
										image_url: { url: `data:image/jpeg;base64,${Buffer.from('back-buf').toString('base64')}` },
									},
								],
							},
						],
					},
				}),
			);
		});

		it('buildMediaContent should correctly classify Audio, Video, PDF, Text, and Images', () => {
			const { buildMediaContent } = require('../nodes/OpenRouter/OpenRouter.node');

			// Audio (mp3)
			const audioResult = buildMediaContent({ mimeType: 'audio/mpeg' }, Buffer.from('mp3-data'));
			expect(audioResult).toEqual({
				type: 'input_audio',
				input_audio: {
					data: Buffer.from('mp3-data').toString('base64'),
					format: 'mp3',
				},
			});

			// Audio (wav)
			const wavResult = buildMediaContent({ mimeType: 'audio/wav' }, Buffer.from('wav-data'));
			expect(wavResult).toEqual({
				type: 'input_audio',
				input_audio: {
					data: Buffer.from('wav-data').toString('base64'),
					format: 'wav',
				},
			});

			// Text / CSV -> Packaged as File with raw Base64 bytes
			const textBuffer = Buffer.from('col1,col2\nval1,val2');
			const textResult = buildMediaContent({ mimeType: 'text/csv' }, textBuffer, 'data.csv');
			expect(textResult).toEqual({
				type: 'file',
				file: {
					filename: 'data.csv',
					file_data: `data:text/csv;base64,${textBuffer.toString('base64')}`,
				},
			});
			// Verify exact byte preservation on decode
			const decodedText = Buffer.from(textResult.file.file_data.split(',')[1], 'base64');
			expect(decodedText).toEqual(textBuffer);

			// PDF -> Packaged as File with raw Base64 bytes
			const pdfBuffer = Buffer.from('%PDF-1.4 mock content');
			const pdfResult = buildMediaContent({ mimeType: 'application/pdf' }, pdfBuffer, 'document.pdf');
			expect(pdfResult).toEqual({
				type: 'file',
				file: {
					filename: 'document.pdf',
					file_data: `data:application/pdf;base64,${pdfBuffer.toString('base64')}`,
				},
			});
			const decodedPdf = Buffer.from(pdfResult.file.file_data.split(',')[1], 'base64');
			expect(decodedPdf).toEqual(pdfBuffer);

			// DOCX -> Packaged as File with standard Office MIME
			const docxBuffer = Buffer.from('mock docx bytes');
			const docxResult = buildMediaContent({ fileExtension: 'docx' }, docxBuffer, 'report.docx');
			expect(docxResult.type).toBe('file');
			expect(docxResult.file.filename).toBe('report.docx');
			expect(docxResult.file.file_data).toContain('application/vnd.openxmlformats-officedocument.wordprocessingml.document');

			// Video -> video_url schema
			const videoResult = buildMediaContent({ mimeType: 'video/mp4' }, Buffer.from('mp4-data'));
			expect(videoResult).toEqual({
				type: 'video_url',
				video_url: {
					url: `data:video/mp4;base64,${Buffer.from('mp4-data').toString('base64')}`,
				},
			});

			// Image
			const imgResult = buildMediaContent({ mimeType: 'image/png' }, Buffer.from('png-data'));
			expect(imgResult).toEqual({
				type: 'image_url',
				image_url: {
					url: `data:image/png;base64,${Buffer.from('png-data').toString('base64')}`,
				},
			});
		});

		it('should process Analyze Content with mixed media (Image + Audio) in All Binaries', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();
			mockExecuteFunctions.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						customer_photo: { data: 'a', mimeType: 'image/jpeg', fileName: 'photo.jpg' } as any,
						voice_note: { data: 'b', mimeType: 'audio/mpeg', fileName: 'voice.mp3' } as any,
					},
				},
			]);

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'analyze';
				if (paramName === 'prompt') return 'Analyze both photo and voice note';
				if (paramName === 'model') return 'google/gemini-2.0-flash';
				if (paramName === 'mediaSource') return 'binary';
				if (paramName === 'allBinaries') return true;
				return undefined;
			});

			(mockExecuteFunctions.helpers.getBinaryDataBuffer as any) = jest.fn()
				.mockResolvedValueOnce(Buffer.from('photo-bytes'))
				.mockResolvedValueOnce(Buffer.from('voice-bytes'));

			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: 'Both photo and voice note analyzed successfully' } }],
			});

			const result = await node.execute.call(mockExecuteFunctions);

			expect(result[0][0].json).toEqual({
				choices: [{ message: { content: 'Both photo and voice note analyzed successfully' } }],
			});

			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					body: {
						model: 'google/gemini-2.0-flash',
						messages: [
							{
								role: 'user',
								content: [
									{ type: 'text', text: 'Analyze both photo and voice note' },
									{
										type: 'image_url',
										image_url: { url: `data:image/jpeg;base64,${Buffer.from('photo-bytes').toString('base64')}` },
									},
									{
										type: 'input_audio',
										input_audio: {
											data: Buffer.from('voice-bytes').toString('base64'),
											format: 'mp3',
										},
									},
								],
							},
						],
					},
				}),
			);
		});
	});

	
		it('should include system message in analyze operation when systemPrompt is provided', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();
			mockExecuteFunctions.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						doc: { data: 'a', mimeType: 'application/pdf', fileName: 'spec.pdf' } as any,
					},
				},
			]);
			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'analyze';
				if (paramName === 'prompt') return 'Please analyze this PDF document';
				if (paramName === 'systemPrompt') return 'You are an expert auditor.';
				if (paramName === 'model') return 'anthropic/claude-3.5-sonnet';
				if (paramName === 'mediaSource') return 'binary';
				if (paramName === 'contentType') return 'file';
				if (paramName === 'allBinaries') return false;
				if (paramName === 'binaryPropertyName') return 'doc';
				return undefined;
			});
			(mockExecuteFunctions.helpers.assertBinaryData as any) = jest.fn().mockReturnValue({ mimeType: 'application/pdf', fileName: 'spec.pdf' });
			(mockExecuteFunctions.helpers.getBinaryDataBuffer as any) = jest.fn().mockResolvedValue(Buffer.from('sample-pdf-bytes'));
			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: 'Audit complete' } }],
			});

			const result = await node.execute.call(mockExecuteFunctions);
			expect(result[0][0].json).toEqual({ choices: [{ message: { content: 'Audit complete' } }] });
			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					body: expect.objectContaining({
						model: 'anthropic/claude-3.5-sonnet',
						messages: [
							{ role: 'system', content: 'You are an expert auditor.' },
							{
								role: 'user',
								content: [
									{ type: 'text', text: 'Please analyze this PDF document' },
									{
										type: 'file',
										file: {
											filename: 'spec.pdf',
											file_data: `data:application/pdf;base64,${Buffer.from('sample-pdf-bytes').toString('base64')}`,
										},
									},
								],
							},
						],
					}),
				}),
			);
		});

		it('should preserve presigned URLs with commas and query parameters in extractImageUrls', () => {
			const { extractImageUrls } = require('../nodes/OpenRouter/OpenRouter.node');
			const presignedUrl = 'https://s3.amazonaws.com/bucket/file.pdf?X-Amz-Signature=abc,123&token=xyz';
			expect(extractImageUrls(presignedUrl)).toEqual([presignedUrl]);
		});

	describe('searchModels with output_modalities', () => {
		it('should query output_modalities=text when operation is message', async () => {
			const mockContext = {
				getCredentials: jest.fn().mockResolvedValue({ apiKey: 'mock-openrouter-key' }),
				getNodeParameter: jest.fn().mockReturnValue('message'),
				helpers: {
					request: jest.fn().mockResolvedValue({
						data: [
							{ id: 'anthropic/claude-3.5-sonnet' },
							{ id: 'openai/gpt-4o' },
						],
					}),
				},
			} as any;

			const result = await node.methods.listSearch.searchModels.call(mockContext);
			expect(mockContext.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'https://openrouter.ai/api/v1/models?output_modalities=text',
				}),
			);
			expect(result.results).toHaveLength(2);
			expect(result.results[0].value).toBe('anthropic/claude-3.5-sonnet');
		});

		it('should filter multimodal models for analyze operation', async () => {
			const mockContext = {
				getCredentials: jest.fn().mockResolvedValue({ apiKey: 'mock-openrouter-key' }),
				getNodeParameter: jest.fn().mockReturnValue('analyze'),
				helpers: {
					request: jest.fn().mockResolvedValue({
						data: [
							{
								id: 'text-only-model',
								architecture: { modality: 'text->text', input_modalities: ['text'] },
							},
							{
								id: 'multimodal-model',
								architecture: { modality: 'text+image->text', input_modalities: ['text', 'image'] },
							},
						],
					}),
				},
			} as any;

			const result = await node.methods.listSearch.searchModels.call(mockContext);
			expect(mockContext.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'https://openrouter.ai/api/v1/models?output_modalities=text',
				}),
			);
			expect(result.results).toHaveLength(1);
			expect(result.results[0].value).toBe('multimodal-model');
		});
	});

	describe('Provider Routing', () => {
		it('should build provider routing config correctly with buildProviderRouting', () => {
			const options = {
				providerEndpoint: 'google-ai-studio/flex',
				allowFallbacks: false,
				serviceTier: 'flex',
				customProvidersOnly: 'deepinfra, groq',
				customProviderOrder: 'Google AI Studio, Together',
				customProvidersIgnore: 'fireworks',
				providerSort: 'price',
				dataCollection: 'deny',
			};

			const result = buildProviderRouting(options);
			expect(result.provider).toEqual({
				only: ['google-ai-studio/flex', 'deepinfra', 'groq'],
				order: ['Google AI Studio', 'Together'],
				ignore: ['fireworks'],
				allow_fallbacks: false,
				sort: 'price',
				data_collection: 'deny',
			});
			expect(result.service_tier).toBe('flex');
		});

		it('should include provider routing in chat completion payload when executing message operation', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'message';
				if (paramName === 'prompt') return 'Hello';
				if (paramName === 'model') return 'google/gemini-2.5-flash';
				if (paramName === 'systemPrompt') return '';
				if (paramName === 'options') {
					return {
						providerEndpoint: 'google-ai-studio/flex',
						allowFallbacks: false,
						serviceTier: 'flex',
					};
				}
				return undefined;
			});

			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: 'Hi there' } }],
			});

			await node.execute.call(mockExecuteFunctions);

			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					body: expect.objectContaining({
						model: 'google/gemini-2.5-flash',
						provider: {
							only: ['google-ai-studio/flex'],
							allow_fallbacks: false,
						},
						service_tier: 'flex',
					}),
				}),
			);
		});

		it('should format endpoints in loadOptions.getProviders correctly', async () => {
			const fakeContext = {
				getCredentials: jest.fn().mockResolvedValue({ apiKey: 'mock-key' }),
				getNodeParameter: jest.fn().mockReturnValue('google/gemini-2.5-flash'),
				getCurrentNodeParameter: jest.fn().mockReturnValue('google/gemini-2.5-flash'),
				helpers: {
					request: jest.fn().mockResolvedValue({
						data: {
							endpoints: [
								{
									tag: 'google-ai-studio/flex',
									provider_name: 'Google AI Studio',
									pricing: { prompt: '0.00000015', completion: '0.00000125' },
								},
							],
						},
					}),
				},
			} as any;

			const result = await node.methods.loadOptions.getProviders.call(fakeContext);
			expect(result).toHaveLength(2);
			expect(result[0].value).toBe('');
			expect(result[1].value).toBe('google-ai-studio/flex');
			expect(result[1].name).toContain('Google AI Studio (Flex)');
		});

		it('should configure loadOptionsDependsOn and allowArbitraryValues correctly for model, providerEndpoint, and fallbackProviders', () => {
			const modelProp = node.description.properties.find((p) => p.name === 'model');
			expect(modelProp?.typeOptions?.loadOptionsDependsOn).toContain('operation');

			const optionsProp = node.description.properties.find((p) => p.name === 'options') as any;
			const providerEp = optionsProp?.options?.find((o: any) => o.name === 'providerEndpoint');
			expect(providerEp?.typeOptions?.loadOptionsDependsOn).toEqual(['model.value', 'model']);
			expect(providerEp?.allowArbitraryValues).toBe(true);

			const fallbackProviders = optionsProp?.options?.find((o: any) => o.name === 'fallbackProviders');
			expect(fallbackProviders?.type).toBe('multiOptions');
			expect(fallbackProviders?.allowArbitraryValues).toBe(true);
			expect(fallbackProviders?.typeOptions?.loadOptionsDependsOn).toEqual(['model.value', 'model']);
		});

		it('should merge providerEndpoint and fallbackProviders into provider.order in order', () => {
			const res = buildProviderRouting({
				providerEndpoint: 'primalabs/mxfp4',
				fallbackProviders: ['together/spot', 'morph/fp8'],
				allowFallbacks: true,
			});
			expect(res.provider).toEqual({
				order: ['primalabs/mxfp4', 'together/spot', 'morph/fp8'],
			});
		});

		it('should omit empty default option in getFallbackProviders', async () => {
			const fakeContext = {
				getCredentials: jest.fn().mockResolvedValue({ apiKey: 'mock-key' }),
				getCurrentNodeParameter: jest.fn().mockReturnValue('deepseek/deepseek-v4.1-flash-1214'),
				getNodeParameter: jest.fn().mockReturnValue('deepseek/deepseek-v4.1-flash-1214'),
				helpers: {
					request: jest.fn().mockResolvedValue({
						data: {
							endpoints: [
								{ tag: 'primalabs/mxfp4', provider_name: 'PrimaLabs' },
								{ tag: 'together/spot', provider_name: 'Together' },
							],
						},
					}),
				},
			} as any;

			const res = await node.methods.loadOptions.getFallbackProviders.call(fakeContext);
			expect(res).toHaveLength(2);
			expect(res[0].value).toBe('primalabs/mxfp4');
			expect(res[1].value).toBe('together/spot');
		});

		it('should use provider.order by default for providerEndpoint so fallbacks work, and provider.only when strict_only', () => {
			const preferOrder = buildProviderRouting({
				providerEndpoint: 'google-ai-studio/flex',
				providerPinningMode: 'prefer_order',
				allowFallbacks: true,
			});
			expect(preferOrder.provider).toEqual({
				order: ['google-ai-studio/flex'],
			});

			const strictOnly = buildProviderRouting({
				providerEndpoint: 'google-ai-studio/flex',
				providerPinningMode: 'strict_only',
			});
			expect(strictOnly.provider).toEqual({
				only: ['google-ai-studio/flex'],
			});
		});

		it('should support fallback models, response caching, reasoning, plugins, sort partition, ZDR, and custom baseUrl', async () => {
			const mockExecuteFunctions = createMockExecuteFunctions();
			mockExecuteFunctions.getCredentials.mockResolvedValue({
				apiKey: 'mock-key',
				baseUrl: 'https://eu.openrouter.ai/api/v1/',
				siteUrl: 'https://app.test',
				appName: 'TestApp',
				defaultSessionId: 'cred-session',
			});

			mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
				if (paramName === 'operation') return 'message';
				if (paramName === 'prompt') return 'Summarize this';
				if (paramName === 'model') return { mode: 'list', value: 'anthropic/claude-sonnet-4' };
				if (paramName === 'systemPrompt') return 'You are concise';
				if (paramName === 'options') {
					return {
						fallbackModels: 'openai/gpt-4o, google/gemini-2.5-flash',
						providerSort: 'price',
						sortPartition: 'none',
						zdr: true,
						serviceTier: 'ultrafast',
						reasoningEffort: 'xhigh',
						enableResponseCache: true,
						enableWebSearch: true,
						enableResponseHealing: true,
						pdfEngine: 'mistral-ocr',
						sessionId: 'workflow-sess-42',
						user: 'user-99',
						responseFormat: 'json_object',
					};
				}
				return undefined;
			});

			(mockExecuteFunctions.helpers.request as jest.Mock).mockResolvedValue({
				choices: [{ message: { content: '{"ok":true}' } }],
			});

			await node.execute.call(mockExecuteFunctions);

			expect(mockExecuteFunctions.helpers.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'https://eu.openrouter.ai/api/v1/chat/completions',
					headers: expect.objectContaining({
						'X-OpenRouter-Cache': 'true',
						'x-session-id': 'workflow-sess-42',
						'X-OpenRouter-Title': 'TestApp',
					}),
					body: expect.objectContaining({
						model: 'anthropic/claude-sonnet-4',
						models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o', 'google/gemini-2.5-flash'],
						reasoning: { effort: 'xhigh' },
						response_format: { type: 'json_object' },
						service_tier: 'ultrafast',
						session_id: 'workflow-sess-42',
						user: 'user-99',
						provider: expect.objectContaining({
							sort: { by: 'price', partition: 'none' },
							zdr: true,
						}),
						plugins: [
							{ id: 'web' },
							{ id: 'response-healing' },
							{ id: 'file-parser', pdf: { engine: 'mistral-ocr' } },
						],
					}),
				}),
			);
		});
	});
});
