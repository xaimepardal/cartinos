-- Regla 38. locale: idioma elegido en el perfil (NULL: el del dispositivo). locale_seen: el último idioma visto en su dispositivo.
ALTER TABLE users ADD COLUMN locale TEXT CHECK (locale IN ('gl', 'es', 'en'));
ALTER TABLE users ADD COLUMN locale_seen TEXT CHECK (locale_seen IN ('gl', 'es', 'en'));
