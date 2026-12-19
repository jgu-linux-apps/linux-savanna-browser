# Bergamot translator (WASM)

Files from the npm package `@browsermt/bergamot-translator` 0.4.9 (`worker/`), unmodified.
Licence: MPL-2.0. Source: https://github.com/browsermt/bergamot-translator

Savanna runs `translator-worker.js` in a Node worker thread of the main process (see `src/translate.js`).
The translation models are downloaded on demand from Mozilla's Firefox Translations model registry
(Remote Settings collection `translations-models`, MPL-2.0) into `~/.config/Linux Savanna Browser/translations/`.
