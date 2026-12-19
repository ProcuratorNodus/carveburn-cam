# Engine notes

The engine is based on OpenBuilds CAM and licensed under AGPL-3.0.

## Upstream Google Fonts key

OpenBuilds' own Google Fonts API key is in `js/basic-cad-text.js` at
upstream commit `7369478`. Count-only evidence from
`git grep -c AIza -- js`:

```text
js/basic-cad-text.js:2
```

The engine never loads that file or uses the key. The renamed fork will
remove the key before promotion.
