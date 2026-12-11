# Emitted contracts

Drop a real `META-INF/apized/contract.json` emitted by an Apized application here, as
`<application>-<engine>-<version>.json`, and the conformance test validates and generates from it.

This directory is empty on purpose: the emitter does not exist yet, so every other fixture in
`test/fixtures/` is hand-written. A hand-written fixture proves the generator is self-consistent; a
real artifact is the only thing that proves the generator and a server agree.

To check one by hand:

```sh
bun run --filter @apized/codegen build
node packages/codegen/dist/cli.js --contract contracts/<file>.json --stdout
```

An OpenAPI document is accepted as well, and is adapted into the same contract first:

```sh
node packages/codegen/dist/cli.js --openapi <application>.openapi.json --stdout
```

Reviewed output is what makes this useful. Generation succeeding only means the artifact is
well-formed, not that it describes the API correctly — in particular, check that the served `path`,
the `operations` list, and the field capabilities match what the application actually does before
trusting anything generated from it.
