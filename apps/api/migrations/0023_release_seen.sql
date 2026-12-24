-- Regla 44: etiqueta de la última versión cuyas novedades vio. El anuncio vigente va en settings ('release').
ALTER TABLE users ADD COLUMN release_seen TEXT;
