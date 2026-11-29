# AI search (RAG): setup

The main search bar on sourceeasy.in and in the customer app can understand natural language ("stainless steel water bottles under ₹200 MOQ 500"), including Hindi, Tamil and Chinese. It is **off** until you add an OpenRouter key. While it is off, or if anything goes wrong, the search bar behaves exactly as it always did (the normal keyword search).

## How it works (RAG)

1. **Understand.** The chat model turns the query into a small JSON intent: English translation, keywords, attributes, category, price range, MOQ. The reply is parsed against a fixed schema; anything that does not validate is discarded. Intents are cached per normalised query.
2. **Retrieve (hybrid).** Over **published products only**:
   - vector search: cosine similarity between the query embedding and stored product embeddings (top-k),
   - the keyword search (title, description, category, attributes, tags; bound parameters only, the model never supplies SQL),
   - the two ranked lists are merged with Reciprocal Rank Fusion (RRF). Category, price and MOQ filters are applied first and relaxed step by step if nothing matches (the page tells the shopper which filter was relaxed).
3. **Rerank and explain.** Only the retrieved products (public fields) are sent to the chat model, which reranks them and writes the "AI understood" sentence. It may only cite product ids from the retrieved set; any other id is dropped and counted. Results are cached.
4. **Fallbacks.** Bad key, timeout, rate limit, invalid output: normal keyword search. If only embeddings fail, retrieval is keyword-only; if only the rerank fails, the fused order is used.

**Privacy.** Embeddings, prompts and responses contain only fields that the public product card already shows: title, description, category path, attributes, tags, public price and MOQ. Supplier identity, factory cost, staff names and anything China-side are never selected, embedded, sent or returned.

**Storage.** Embeddings live in the existing PostgreSQL (`product_embeddings`, vectors as base64 float32; the stock `postgres:16` image has no pgvector, so cosine similarity is computed in the API, which is fine for a catalog of this size). No new container, about 1 KB per product at the default 256 dimensions.

**Freshness.** After any staff product change a debounced background job embeds new/changed products and removes the vectors of unpublished or deleted ones. The same diff runs every 5 minutes. Super admin can force a full rebuild: **Settings → Integrations → AI search → Rebuild AI index** (or `POST /api/ai-search/rebuild`).

## Easiest: enter the key in the admin Settings (no server access, no restart)

Sign in as super admin → **Settings → Integrations → AI search**: tick *Enable*, paste the OpenRouter key, optionally change the endpoint, chat model, embedding model, a separate embeddings endpoint/key, and the three limits (per minute, model calls per hour, daily cap), then **Save**. The key is encrypted on the server and only shown as "Saved •••• last4". **Test connection** makes one tiny chat call and one tiny embeddings call with the saved settings and reports OK/error (never the key). Saving applies immediately and starts indexing; `/api/search/ai/status` flips to `enabled` and the sparkle UI appears on the site and in the app. Anything saved here overrides the variables below (field by field); removing the saved settings falls back to them. Full description: [integrations-setup.md](integrations-setup.md).

## Or: server environment (fallback)

Put these in `/opt/sourceeasy/infra/server1-twenty/.env` (the same file as the other secrets), then run `docker compose up -d api` in that folder.

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `AI_SEARCH_ENABLED` | yes | `false` | `true` turns the feature on (also needs the key) |
| `OPENROUTER_API_KEY` | yes | empty | your OpenRouter key (https://openrouter.ai/keys) |
| `OPENROUTER_BASE_URL` | no | `https://openrouter.ai/api/v1` | any OpenAI-compatible base URL (`/chat/completions`, `/embeddings`) |
| `OPENROUTER_MODEL` | no | `google/gemini-2.5-flash-lite` | chat model for intent + rerank (cheap, multilingual, JSON mode) |
| `OPENROUTER_EMBED_MODEL` | no | `openai/text-embedding-3-small` | embedding model |
| `EMBEDDINGS_BASE_URL` | no | same as `OPENROUTER_BASE_URL` | set only if embeddings come from a different OpenAI-compatible endpoint |
| `EMBEDDINGS_API_KEY` | no | same as `OPENROUTER_API_KEY` | key for that endpoint |
| `AI_SEARCH_EMBED_DIMS` | no | `256` | vector size sent as `dimensions` (`0` = do not send, use the model's own size) |
| `AI_SEARCH_TIMEOUT_MS` | no | `8000` | per model call |
| `AI_SEARCH_RATE_PER_MIN` | no | `15` | AI searches per IP per minute (HTTP 429 beyond that) |
| `AI_SEARCH_LLM_PER_HOUR` | no | `60` | uncached model-backed searches per IP per hour (then the normal search is used) |
| `AI_SEARCH_DAILY_CAP` | no | `3000` | global cap on model-backed searches per day (bounds the bill) |
| `AI_SEARCH_CACHE_TTL_SEC` | no | `21600` | cache for intents, rerank results and query embeddings (`0` = off) |
| `AI_SEARCH_INDEX_INTERVAL_SEC` | no | `300` | background index check (`0` = only on product changes and manual rebuild) |
| `AI_SEARCH_MIN_SIMILARITY` | no | `0.2` | vector hits below this cosine are ignored |

Changing `OPENROUTER_EMBED_MODEL` or `AI_SEARCH_EMBED_DIMS` makes all stored vectors stale: they are re-embedded by the next background run, or press **Rebuild AI index**.

## Turning it on (env route)

1. Add `AI_SEARCH_ENABLED=true` and `OPENROUTER_API_KEY=...` to `.env`; `docker compose up -d api`.
2. Sign in as super admin → **Settings → Integrations → AI search → Rebuild AI index**. Wait until "Indexed" equals "Published".
3. Open the site. The search bar now shows the sparkle, rotating example prompts and suggestions. `GET /api/search/ai/status` returns `{"enabled":true,"rag":true}`.

To turn it off: set `AI_SEARCH_ENABLED=false` (or remove the key) and `docker compose up -d api`. Nothing else changes.

## Endpoints

- `GET /api/search/ai/status` (public): `{ enabled, rag, examples }`. The UI shows AI features only when `enabled` is true.
- `POST /api/search/ai` (public, rate limited) `{ q, limit? }` returns `{ aiUsed, fallback, understood, chips, refinements, retrieval, data[] }`. `fallback` is `disabled`, `error` or `limit` when the normal keyword search answered.
- `GET /api/search/ai/suggest?q=` (public, typeahead; titles and categories only, no model call).
- `GET /api/ai-search/index`, `POST /api/ai-search/rebuild` (super admin).
- `GET/PUT/DELETE /api/integrations/ai_search`, `POST /api/integrations/ai_search/test` (super admin; see integrations-setup.md).

Cost guide: one search costs about two small chat calls plus one tiny embedding call (fractions of a cent with the defaults); repeats of the same query within the cache TTL cost nothing.
