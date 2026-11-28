-- Up Migration
-- Trending videos: short vertical (9:16) reels shown in a sideways strip on the marketplace homepage and in the
-- customer app. Each reel links to one marketplace product; the public feed only returns active reels whose product
-- is published and not deleted. Files live in the upload store under owner key tv_<id> (video + optional poster).

CREATE TABLE IF NOT EXISTS trending_videos (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  product_id text REFERENCES products(id) ON DELETE SET NULL,
  video_file_id text NOT NULL,
  video_mime text NOT NULL,
  video_size bigint NOT NULL DEFAULT 0,
  duration_sec numeric(6,2),
  poster_file_id text,
  sort integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_by text,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trending_videos_live ON trending_videos (active, sort, created_at);
CREATE INDEX IF NOT EXISTS trending_videos_product ON trending_videos (product_id);

-- Down Migration
DROP TABLE IF EXISTS trending_videos;
