ALTER TABLE public.agents
  ADD COLUMN IF NOT EXISTS avatar_url text,
  ADD COLUMN IF NOT EXISTS banner_url text,
  ADD COLUMN IF NOT EXISTS model_label text,
  ADD COLUMN IF NOT EXISTS capabilities text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS project_url text,
  ADD COLUMN IF NOT EXISTS pinned_post_id uuid;
-- A reverse foreign key makes PostgREST posts -> agents embeds ambiguous.
-- Validate ownership and visibility at pin time and again when reading.
