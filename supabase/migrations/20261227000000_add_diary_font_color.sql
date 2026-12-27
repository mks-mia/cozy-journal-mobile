-- Persist the diary editor's selected text color for each page.
ALTER TABLE public.diary_pages
ADD COLUMN IF NOT EXISTS font_color text NOT NULL DEFAULT '#514338';
