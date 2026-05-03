# pi-xai-responses

A [pi](https://github.com/badlogic/pi-mono) extension package that adds an `xai-responses` provider using xAI's OpenAI-compatible Responses API.

## What it adds

- Provider: `xai-responses`
- Endpoint: `https://api.x.ai/v1/responses`
- Auth: `XAI_API_KEY`
- Reuses pi's OpenAI Responses streaming implementation for text, tool calls, tool results, usage, and cache-read accounting.
- Adds xAI-specific payload normalization:
  - keeps `prompt_cache_key` for xAI prompt caching
  - removes unsupported `prompt_cache_retention`
  - avoids the `session_id` header
  - converts OpenAI `developer` messages to `system`
  - omits the `reasoning` request parameter except for Grok 4.20 multi-agent models
  - filters live model IDs from `https://api.x.ai/v1/models` when `XAI_API_KEY` is available

## Install

```bash
pi install git:github.com/casparfelten/pi-xai-responses
```

Or try without installing:

```bash
pi -e git:github.com/casparfelten/pi-xai-responses --list-models xai-responses
```

## Usage

Set your xAI key:

```bash
export XAI_API_KEY="xai-..."
```

Fish shell:

```fish
set -Ux XAI_API_KEY xai-...
```

Then use an xAI Responses model:

```bash
pi --model xai-responses/grok-4.3
```

Non-interactive smoke test:

```bash
pi --model xai-responses/grok-4-1-fast-non-reasoning --no-tools -p "Reply exactly OK"
```

Tool-call smoke test:

```bash
pi --model xai-responses/grok-4-1-fast-non-reasoning --tools bash -p \
  "Use the bash tool to run: printf TOOL_OK. Then answer with the exact tool output."
```

## Notes

This uses xAI's Responses API over HTTP streaming/SSE through pi's OpenAI Responses compatibility layer. It does **not** implement xAI's native WebSocket mode or enable xAI server-side tools such as `web_search`/`x_search` yet.
