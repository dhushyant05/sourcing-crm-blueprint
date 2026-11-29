-- Up Migration
-- AI search (RAG): one embedding per published marketplace product, built from PUBLIC fields only
-- (title, summary, category path, attributes, tags, public price/MOQ). Never supplier identity or China-side data.
-- The VPS Postgres is the stock postgres:16 image (no pgvector), so the vector is stored as base64 little-endian float32
-- and similarity is computed in the app (the catalog is small). The table is empty and unused until AI search is enabled.

CREATE TABLE IF NOT EXISTS product_embeddings (
  product_id text PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  content_hash text NOT NULL,
  model text NOT NULL,
  dims integer NOT NULL,
  vec text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
