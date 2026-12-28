# n8n-nodes-openrouter-official

The **Ultimate OpenRouter Toolkit for n8n**. This comprehensive suite solves the most critical shortcomings in n8n's native AI capabilities, bringing unprecedented flexibility, multimodal power, vector embeddings, advanced RAG reranking, prompt caching, and System One structured decision-making to your workflows.

Developed and maintained by **[Jay Nguyen (Nguyễn Thiệu Toàn)](https://nguyenthieutoan.com)**.

🛡️ **[Verified n8n Creator](https://n8n.io/creators/nguyenthieutoan)** | 💼 CEO/Founder of **[GenStaff](https://genstaff.net)**

**Connect with me:**  
[![LinkedIn](https://img.shields.io/badge/LinkedIn-0077B5?style=flat&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/nguyenthieutoan) [![Facebook](https://img.shields.io/badge/Facebook-1877F2?style=flat&logo=facebook&logoColor=white)](https://www.facebook.com/nguyenthieutoan) [![Website](https://img.shields.io/badge/Website-nguyenthieutoan.com-brightgreen?style=flat)](https://nguyenthieutoan.com) [![Email](https://img.shields.io/badge/Email-me%40nguyenthieutoan.com-blue?style=flat)](mailto:me@nguyenthieutoan.com)

---

## 🌟 Why is this package a game-changer for n8n?

While n8n provides a solid foundation for AI Agent workflows, it has historical limitations when it comes to model variety, embedding flexibility, RAG document reranking, prompt caching costs, and deterministic decision-making. **This package fixes all of that.**

By integrating OpenRouter deeply into n8n's standard operations and Advanced AI (LangChain) engine, you unlock **eight specialized, enterprise-grade nodes** covering every AI workflow need:

### 1. The Core `OpenRouter` Node (Chat & Multimodal Analysis)
n8n natively requires you to set up separate credentials, billing, and nodes for OpenAI, Anthropic, Google, etc. Furthermore, handling multimodal inputs (like PDFs, audio, video) can be notoriously clunky.
* **The Solution:** A unified node that connects to **hundreds of models** via a single API key for both text generation and multimodal content analysis.
* **Unmatched Multimodal Power:** Easily analyze ANY content—from plain text to complex documents (PDFs), images, audio, and video (provided the selected model, like Gemini or Claude, supports it). Seamlessly supports processing all incoming binary files at once (**Include All Binaries**), comma-separated binary properties, or comma-separated lists of **Image URLs** with automatic bracket/quote/whitespace sanitization.
* **Resilient Multi-Model & Provider Fallbacks:** Configure **Fallback Models** (`models: [primary, ...]`) for automatic cross-model failover, choose between **Prefer First with Failover (`provider.order`)** and **Strict Lock (`provider.only`)**, plus **Sort Partition (`none`)**, **Zero Data Retention (`zdr`)**, **Require Parameters**, and **`ultrafast` / `flex` / `priority` Service Tiers**.
* **2026 Power Features:** Native **Prompt Caching** (`cache_control` + `1h` TTL), **Exact-Match Response Caching** (`X-OpenRouter-Cache: true` for zero-cost identical hits), **Reasoning Effort** (`none` through `xhigh` / `max`), **JSON Mode**, **Web Search Plugin**, **Response Healing Plugin**, **PDF File Parser** (`pdf-text` / `mistral-ocr`), and **`session_id`** observability.

### 2. `EmbeddingsOpenRouter` Node (Vector Embeddings)
n8n's native embedding options are highly restricted (mostly defaulting to OpenAI or a few others).
* **The Solution:** A massive step forward for RAG setups. Generate vector embeddings with any OpenRouter embedding model, complete with **Custom Dimensions**, **Input Type** (`search_query`, `search_document`, `classification`, `clustering`), **Batch Size / Timeout**, and **Provider Routing / Failover / ZDR**.

### 3. `RerankerOpenRouter` Node (Document Compressor)
Retrieval alone often yields irrelevant context, leading to hallucinations. Native n8n severely lacks accessible, high-quality Rerankers (often forcing you to use Cohere).
* **The Solution:** Brings OpenRouter's unified `/api/v1/rerank` endpoint into the `Document Compressor` layer of n8n across Cohere, VoyageAI, Qwen, and NVIDIA models. Includes **`Top N`** filtering, **Provider Routing & ZDR**, empty-query/empty-document guards, and **Fallback to Original Order on Error** so a transient rerank outage never breaks your RAG pipeline.

### 4. `OpenRouterCacheChatModel` Node (LangChain AI Language Model with Prompt Caching, Fallbacks & Provider Routing)
Repeatedly sending large system prompts, extensive documentation, or few-shot examples to generative LLMs in n8n AI Agents leads to unnecessary token costs and slow response times. Furthermore, OpenRouter often routes requests across different backend providers (e.g., Google AI Studio vs. Google Vertex), which have different prices and service tiers.
* **The Solution:** A high-performance Chat Model node for n8n AI Agents and chains featuring **automatic Prompt Caching injection** (`cache_control: { type: "ephemeral" }`), **Response Caching** (`X-OpenRouter-Cache: true`), **Model Fallbacks** (`models: [...]`), and **advanced Provider Routing**.
* **Smart Breakpoints:** Intelligently tags system messages and previous user conversation turns to trigger cache hits on supported OpenRouter providers (Anthropic, DeepSeek, Google, etc.) with sticky **`session_id`** routing.
* **Provider Routing & Failover:**
  - **Dynamic Endpoint Selector:** Select specific provider endpoints directly from a live dropdown (auto-reloading when you change models) complete with real-time pricing per 1M tokens, uptime, and `[Degraded]` / `[Implicit-Cache]` badges.
  - **Prefer First (`provider.order`) vs. Strict Lock (`provider.only`):** Choose whether a selected endpoint acts as a preferred primary with automatic failover or a strict single-provider lock (`Allow Fallbacks: false`).
  - **Service Tiers & Reasoning:** Supports `Flex`, `Priority`, and `Ultra Fast` tiers, `Reasoning Effort` (`none`–`xhigh`–`max`), `Require Parameters`, `Sort Partition: none`, and `Zero Data Retention (ZDR)`.
* **Cost & Latency Optimization:** Slashes recurring prompt token costs by up to 90% and dramatically cuts Time-to-First-Token (TTFT) for complex agentic workflows.

### 5. `OpenRouter Decisions (System One)` Node
Traditional LLMs are often misused for narrow software decisions (like classification, gatekeeping, or triage), introducing high latency, hallucinations, and fragile JSON parsing.
* **The Solution:** A dedicated decision node interfacing with OpenRouter's promoted GA Decisions router (`/api/v1/decisions`) and live System One decision models (`typesafe/jev-1.14`, `typesafe/jev-1.13`, `liquid/d1.2`, `cloudflare/clef-flash`, `inception/mercury-decide:free`, `upstage/solar-decide`, etc.) discovered dynamically via `https://openrouter.ai/api/v1/models?output_modalities=decisions`.
* **Deterministic, Typed & Fail-Closed:** System One models evaluate application state against typed questions (`noul`/`predicate`, `choice`, `score`, and v1 `extract_*` / `box` in JSON mode) and return calibrated probabilities and confidence scores. Refusals automatically fail closed (`decision[key] = null`, `confidence[key] = 0`, `hasRefusal: true`, `isAmbiguous: true`).
* **Zero Output Token Cost & Provider Routing:** You only pay for input tokens while configuring provider routing (`order`, `only`, `ignore`, `allow_fallbacks`, `zdr`, `data_collection`) and observability (`session_id`, `trace`, `user`).
* **Three Core Mathematical Primitives:**
  - **`Choice`**: Picks one discrete option from mutually exclusive alternatives with calibrated confidence.
  - **`Noul`**: Evaluates whether a boolean condition holds true (probability 0.0 to 1.0; 0.5 represents maximum ambiguity).
  - **`Score`**: Places input onto an ordered continuous scale (probability-weighted position from 0 to N-1).
* **Game-Changing Patterns:**
  - **Gate Agent Tool Calls:** Safeguard autonomous agents by validating tool parameters before execution.
  - **LLM Verification Cascades:** Draft with cheap models, verify faithfulness with Jev/D1, and escalate to expensive models only on failure (cutting costs by 80%+).
  - **Support & Lead Triage:** Evaluate department, bug status, and urgency in a single parallel request under 150ms.

### 6. `OpenRouter Image Generation` Node
Traditional image generation nodes often lock you into rigid defaults, failing to expose provider-specific capabilities or image editing workflows.
* **The Solution:** A dedicated image generation node interfacing with OpenRouter's unified Image API (`/api/v1/images`), dynamically discovering all live image models (FLUX, Recraft, SDXL, GPT Image, ByteDance Seedream, etc.).
* **Full Parameter & Routing Control:**
  - **Aspect Ratio & Resolution:** Pick from standard aspect ratios (`1:1`, `16:9`, `9:16`, `4:3`, `3:2`, `21:9`, `auto`) and normalized tiers (`512`, `768`, `1K`, `1.5K`, `2K`, `4K`) or explicit pixel dimensions.
  - **Transparent Backgrounds:** Native `background: transparent` support for generating icons, logos, and stickers without backgrounds.
  - **Image-to-Image / Style Reference:** Pass reference images via n8n binary properties or comma/newline-separated public image URLs to guide style, edit, or transform images.
  - **Format, Compression & Provider Failover:** Output as PNG, JPEG, WebP, or SVG with customizable compression, seeds, multi-image (`n`), and provider routing (`order`, `only`, `ignore`, `allow_fallbacks`, `sort`, `zdr`, `session_id`).

### 7. `OpenRouter Audio Studio` Node
A full-spectrum speech engine interfacing with OpenRouter's Speech (`/api/v1/audio/speech`) and Transcriptions (`/api/v1/audio/transcriptions`) APIs.
* **Text to Speech (TTS):**
  - **Voice Cloning & Design:** Stateless zero-shot voice cloning using binary or URL reference audio clips (`input_references`) and optional transcripts.
  - **Flexible Voice & Delivery:** Leave `Voice` blank for models with provider defaults or that disallow `voice` (e.g., `qwen/qwen-audio-3.1-tts-next`), pass free-text **Delivery Instructions**, and choose from `mp3`, `wav`, `pcm`, `opus`, or `flac` at speeds from `0.25` to `4.0`.
  - **Provider Routing & ZDR:** Full control over `order`, `only`, `ignore`, `allow_fallbacks`, `zdr`, `data_collection`, and `session_id`.
* **Speech to Text (STT / Transcriptions):**
  - **Speaker Diarization & Timestamps:** Identify distinct speakers (`Speaker 1`, `Speaker 2`) and generate word/segment timestamps.
  - **Context Prompting & Domain Keyterms:** Pass free-text **Context Prompts** (`prompt`) and custom vocabulary lists (`keyterms`) to maximize recognition accuracy, plus provider routing and ZDR.
  - **Dual Source:** Accepts incoming binary audio files or direct remote audio URLs.

### 8. `OpenRouter Video Studio` Node
A dedicated generative video studio interfacing with OpenRouter's Video API (`/api/v1/videos`) across Wan, Veo, Kling, Hailuo, Seedance, and more.
* **Text-to-Video, Image-to-Video & Reference-to-Video:** Automatically maps First/Last frames to `frame_images` (`frame_type: "first_frame" | "last_frame"`) and Style/Subject references to `input_references`.
* **Full Spec Compliance:** Supports resolutions up to `4K` (`480p`, `720p`, `768p`, `1080p`, `1K`, `2K`, `4K`), explicit `WIDTHxHEIGHT` size, aspect ratios (`16:9` through `9:21`), audio generation, webhook `callback_url`, provider routing (`order`, `only`, `ignore`, `data_collection`), authenticated `unsigned_urls` downloads, and clean terminal handling for `completed`, `failed`, `cancelled`, and `expired` states.

---

## 🚀 Installation

Go to **Settings > Community Nodes** in your n8n instance and install:

```bash
n8n-nodes-openrouter-official
```

## ⚙️ Credentials Configuration

1. Get your API Key from the [OpenRouter Console](https://openrouter.ai/keys).
2. In n8n, set up a new **OpenRouter API** credential:
   * **API Key**: Enter your OpenRouter API key.
   * **Base URL (Optional)**: Defaults to `https://openrouter.ai/api/v1`. Change to `https://eu.openrouter.ai/api/v1` or `https://us.openrouter.ai/api/v1` for In-Region Routing.
   * **Site URL (Optional)**: Your application's URL for OpenRouter rankings (`HTTP-Referer`).
   * **Site Name (Optional)**: Your application's name (`X-Title` / `X-OpenRouter-Title`).
   * **Default Session ID (Optional)**: Default `x-session-id` for sticky prompt caching and request grouping.

*(Bonus: You can use the built-in **Test Connection** button in n8n to instantly verify your API key!)*

## 📚 Included Nodes

| Node | Type | Description |
|------|------|-------------|
| **OpenRouter** | Standard Action Node | Unified gateway to generate text and analyze multimodal content (PDFs, images, audio, video, documents). |
| **OpenRouter Image Generation** | Standard Action Node | Dedicated image studio with full parameter control (aspect ratio, resolution, transparent backgrounds, seed, image-to-image). |
| **OpenRouter Video Studio** | Standard Action Node | Dedicated video studio supporting text-to-video, image-to-video, camera control, and audio generation. |
| **OpenRouter Audio Studio** | Standard Action Node | Comprehensive audio suite: Text to Speech with Voice Cloning and Speech to Text with Speaker Diarization, Word Timestamps, and Keyterms. |
| **OpenRouter Decisions (System One)** | Standard Action Node | Fast, typed, probabilistic decision-making (Choice, Noul, Score) using live System One models on OpenRouter. |
| **OpenRouter Embeddings** | Advanced AI (LangChain) | Generate vector embeddings using any supported OpenRouter model for your Vector Stores. |
| **OpenRouter Reranker** | Advanced AI (LangChain) | Rerank and compress documents dynamically in RAG workflows to boost context accuracy. |
| **OpenRouter Cache Chat Model** | Advanced AI (LangChain) | Chat model with prompt caching and strict provider routing/pinning (Flex tier, fallback control). |

## 🎯 OpenRouter Decisions (System One) — Rapid Probabilistic Decisions

The **OpenRouter Decisions** node integrates OpenRouter's native Decisions API powered by TypeSafe Jev (System One). Unlike standard LLMs that generate conversational prose or unpredictable markdown JSON blocks, System One models make **instant, typed, and mathematically calibrated decisions** with zero output token latency and **100% free output tokens** (billed only on input tokens).

### 💡 The 3 Decision Types (Primitives):
1. **Yes / No (Boolean - Noul)**: Evaluates whether a condition holds true. Returns a calibrated probability from `0.0` (Definite No) to `1.0` (Definite Yes). A score of `0.5` represents maximum ambiguity (50/50 uncertainty).
2. **Choice (Classification)**: Picks the single best option from predefined categories. Returns the winning key, confidence score, and full probability distribution.
3. **Score (Ordered Scale)**: Places input onto an ordered scale (e.g. Low, Medium, High urgency) and returns a probability-weighted continuous score.

### ⚡ Downstream Workflow Integration:
When **Simplify Output** is enabled (default), decisions are automatically flattened directly to the root for instant conditional branching in n8n:
- **IF Node**: Use `{{ $json.verdict.is_urgent }}` (boolean `true`/`false`) or `{{ $json.decision.is_urgent >= 0.8 }}`.
- **Switch Node**: Use `{{ $json.decision.category }}` to route between teams (e.g. `support`, `billing`, `sales`).
- **Human Review**: When **Flag Ambiguity** is enabled, route edge cases where `{{ $json.isAmbiguous }}` is `true` directly to human operators.

## License

[MIT](LICENSE)


