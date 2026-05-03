import {
	getModels,
	streamSimpleOpenAIResponses,
	type Api,
	type AssistantMessageEventStream,
	type Context,
	type Model,
	type SimpleStreamOptions,
} from "@mariozechner/pi-ai";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

const XAI_RESPONSES_API = "xai-responses";
const XAI_BASE_URL = "https://api.x.ai/v1";

function isConfigurableMultiAgentModel(modelId: string): boolean {
	return /grok-4\.20.*multi-agent/.test(modelId);
}

/**
 * xAI's Responses API supports automatic reasoning on current reasoning models.
 * Per xAI docs, the `reasoning` request parameter itself is only valid for the
 * Grok 4.20 multi-agent family, where it controls the number of agents. For the
 * rest, omit it entirely or xAI returns an error.
 */
export function normalizeXaiResponsesPayload(payload: unknown): unknown {
	if (!payload || typeof payload !== "object") return payload;

	const params = { ...(payload as Record<string, unknown>) };
	const modelId = typeof params.model === "string" ? params.model : "";

	// xAI documents prompt_cache_key for Responses API, but not OpenAI's
	// prompt_cache_retention extension. Keep caching sticky via sessionId ->
	// prompt_cache_key and avoid sending the unsupported retention field.
	delete params.prompt_cache_retention;

	// xAI examples use system messages. Avoid provider-specific validation issues
	// from OpenAI's newer developer role when replaying system prompts.
	if (Array.isArray(params.input)) {
		params.input = params.input.map((item) => {
			if (item && typeof item === "object" && (item as { role?: unknown }).role === "developer") {
				return { ...(item as Record<string, unknown>), role: "system" };
			}
			return item;
		});
	}

	if (!isConfigurableMultiAgentModel(modelId)) {
		delete params.reasoning;
		return params;
	}

	const reasoning = params.reasoning;
	if (reasoning && typeof reasoning === "object" && (reasoning as { effort?: unknown }).effort === "none") {
		delete params.reasoning;
	}
	return params;
}

function toResponsesModel(model: Model<Api>) {
	const configurableReasoning = isConfigurableMultiAgentModel(model.id);
	return {
		id: model.id,
		name: `${model.name} (Responses)`,
		reasoning: configurableReasoning,
		thinkingLevelMap: configurableReasoning
			? {
					off: null,
					minimal: null,
					low: "low",
					medium: "medium",
					high: "high",
					xhigh: "xhigh",
				}
			: undefined,
		input: model.input,
		cost: model.cost,
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
		compat: {
			// Responses prompt caching uses `prompt_cache_key`; do not add a
			// separate session_id header for xAI.
			sendSessionIdHeader: false,
			// xAI docs do not document prompt_cache_retention. This also prevents
			// PI_CACHE_RETENTION=long from adding an unsupported field.
			supportsLongCacheRetention: false,
		},
	};
}

function humanizeModelId(id: string): string {
	return id
		.split("-")
		.map((part) => (part.length > 0 ? part[0].toUpperCase() + part.slice(1) : part))
		.join(" ")
		.replace(/Grok (\d)/, "Grok $1")
		.replace(/Non Reasoning/g, "Non-Reasoning");
}

function inferFetchedModel(id: string, knownModels: Model<Api>[]) {
	const template =
		(id.startsWith("grok-code")
			? knownModels.find((model) => model.id === "grok-code-fast-1")
			: id.startsWith("grok-4-0709")
				? knownModels.find((model) => model.id === "grok-4")
				: id.includes("multi-agent")
					? knownModels.find((model) => model.id === "grok-4.20-0309-reasoning")
					: undefined) ??
		knownModels.find((model) => model.id === "grok-4.3") ??
		knownModels.find((model) => model.id === "grok-4-fast-reasoning") ??
		knownModels.find((model) => model.id === "grok-4-1-fast-reasoning") ??
		knownModels[0];
	if (!template) return undefined;

	return toResponsesModel({
		...template,
		id,
		name: humanizeModelId(id),
		input: id.includes("grok-code") ? ["text"] : template.input,
	} as Model<Api>);
}

function isOfflineMode(): boolean {
	const value = process.env.PI_OFFLINE?.toLowerCase();
	return value === "1" || value === "true" || value === "yes" || process.argv.includes("--offline");
}

export async function fetchAvailableXaiModelIds(apiKey?: string): Promise<Set<string> | undefined> {
	if (!apiKey || isOfflineMode()) return undefined;

	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 5_000);
	try {
		const response = await fetch(`${XAI_BASE_URL}/models`, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: controller.signal,
		});
		if (!response.ok) return undefined;
		const data = (await response.json()) as { data?: Array<{ id?: string }> };
		const ids = new Set<string>();
		for (const item of data.data ?? []) {
			if (typeof item.id === "string" && item.id.startsWith("grok-") && !item.id.startsWith("grok-imagine-")) {
				ids.add(item.id);
			}
		}
		return ids.size > 0 ? ids : undefined;
	} catch {
		return undefined;
	} finally {
		clearTimeout(timeout);
	}
}

export function buildXaiResponsesModels(availableModelIds?: Set<string>) {
	const knownModels = getModels("xai") as Model<Api>[];
	const models = knownModels
		.filter((model) => !availableModelIds || availableModelIds.has(model.id))
		.map((model) => toResponsesModel(model));

	if (availableModelIds) {
		const knownIds = new Set(knownModels.map((model) => model.id));
		for (const id of availableModelIds) {
			if (!knownIds.has(id)) {
				const inferred = inferFetchedModel(id, knownModels);
				if (inferred) models.push(inferred);
			}
		}
	}

	return models.sort((a, b) => a.id.localeCompare(b.id));
}

export function streamXaiResponses(
	model: Model<Api>,
	context: Context,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	return streamSimpleOpenAIResponses(model as Model<"openai-responses">, context, {
		...options,
		onPayload: async (payload, requestModel) => {
			const normalized = normalizeXaiResponsesPayload(payload);
			const nextPayload = await options?.onPayload?.(normalized, requestModel);
			return nextPayload ?? normalized;
		},
	});
}

export default async function xaiResponsesExtension(pi: ExtensionAPI) {
	const availableModelIds = await fetchAvailableXaiModelIds(process.env.XAI_API_KEY);

	pi.registerProvider("xai-responses", {
		name: "xAI Responses",
		baseUrl: XAI_BASE_URL,
		apiKey: "XAI_API_KEY",
		api: XAI_RESPONSES_API,
		models: buildXaiResponsesModels(availableModelIds),
		streamSimple: streamXaiResponses,
	});
}
