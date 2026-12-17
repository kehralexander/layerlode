# Model packages

A package is a directory that owns shared files while keeping the printable
models below it separate. It is useful for creator bundles that contain common
instructions, licences, archives or images alongside multiple model folders.

Declare a package by placing `.layerlode-package.json` in its root:

```text
TitanPals Cosmic Duo/
├── .layerlode-package.json
├── Assembly Instructions.pdf
├── Complete Package.zip
├── preview.webp
├── Astro/
│   ├── .layerlode.json
│   └── astro.stl
└── Rocket/
    ├── .layerlode.json
    └── rocket.stl
```

The package page shows the package preview first, followed by links to the
child models, then files owned directly by the package (including files in
conventional image folders). Files inside child model directories remain
attached to their respective models and are not duplicated into the package.

The package sidecar uses the same versioned JSON fields as `.layerlode.json`:

```json
{
  "version": 1,
  "name": "TitanPals Cosmic Duo",
  "creator": "TitanPals",
  "notes": "Two related assembly kits",
  "tags": ["kit", "space"],
  "previewFile": "preview.webp"
}
```

The distinction between the two sidecars is intentional:

- `.layerlode.json` declares one model and absorbs its subtree.
- `.layerlode-package.json` declares a package and preserves every model
  boundary below it.

Both files are metadata only. Layerlode continues to index the original
directory structure in place and does not move or duplicate creator files.

Before the rename to Layerlode these files were called `.printbench.json` and
`.printbench-package.json`. Both old names are still read, so libraries mounted
read-only keep working unchanged. When Layerlode next writes a model's sidecar it
uses the new name and removes the old file.
