# Example: CommonJS app on Zod 3

A React Native style app that uses Zod 3: CommonJS, TypeScript 5.0 pinned by an npm override,
`zod@3.23.8`, and npm's `legacy-peer-deps`. Its `verify` script generates a TanStack Query client
and Zod 3 validators with `--zod-version 3`, type-checks them with `NodeNext` and `bundler`
resolution, compiles them to CommonJS, and runs the validators and the validation middleware.

`release-artifacts verify` installs this example with npm against the packed tarballs and runs
`verify`.
