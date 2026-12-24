# Colegas

- Documentación técnica en docs/ (índice en docs/README.md); las reglas de dominio, en docs/reglas.md.
- Cada PR, sea corrección o función nueva, deja al día en el mismo PR lo que cambie de docs/, los tres README y sus GIF.
- Antes de tocar la interfaz, los iconos o los correos, lee [DESIGN.md](DESIGN.md).
- Mantén al día los tres README: README.md (inglés), README.es.md y README.gl.md. Si cambia una funcionalidad visible, actualiza su sección en los tres y regenera su GIF (`node scripts/gifs.mjs <escena>`, ver README). Si añades una sección nueva, añade su escena al script.
- Nada de datos personales ni secretos en el repo (es público): emails, IDs de cuentas personales y claves van en secrets de wrangler o en `.dev.vars`.
