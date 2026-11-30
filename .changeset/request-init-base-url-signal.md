---
"@shipworthy/openapi-cli": patch
"@shipworthy/openapi-fetch": patch
"@shipworthy/openapi-generator": patch
"@shipworthy/openapi-overlay": patch
"@shipworthy/openapi-parser": patch
"@shipworthy/openapi-react-query": patch
"@shipworthy/openapi-standard-schema": patch
"@shipworthy/openapi-tanstack-query": patch
"@shipworthy/openapi-transformer": patch
"@shipworthy/openapi-typescript": patch
"@shipworthy/openapi-validator": patch
"@shipworthy/openapi-zod": patch
---

Let an `onRequestInit` hook return `baseUrl` and `signal` with the request input, to send one request to another base URL or give it a timeout without rebuilding the `Request` in a custom `fetch`. Leaving either out keeps the client's or the caller's, so query cancellation still works. The client also reads `globalThis.fetch` for each request instead of when it is created, so a `fetch` replaced later, such as by MSW, is used without passing a `fetch` option.
