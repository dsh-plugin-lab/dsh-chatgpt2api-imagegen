<p align="center">
  <img src="icon.svg" alt="dsh-chatgpt2api-imagegen" width="80" height="80">
</p>

<h1 align="center">dsh-chatgpt2api-imagegen</h1>

<div align="center">
  <p><strong>Image generation and editing for the model, with background jobs and model-visible outputs.</strong></p>

  <p><em>面向模型的图片生成与编辑，支持后台作业与模型可见输出。</em></p>

  <p>
    <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat&logo=deepseek&logoColor=white" alt="powered by dsh"></a>
  </p>

  <p>
    <a href="https://github.com/dsh-plugin-lab/dsh-chatgpt2api-imagegen/actions/workflows/ci.yml"><img src="https://github.com/dsh-plugin-lab/dsh-chatgpt2api-imagegen/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=flat" alt="MIT license"></a>
  </p>

  <p>
    Changes per version → <a href="https://github.com/dsh-plugin-lab/dsh-chatgpt2api-imagegen/releases">Releases</a> (one per npm version)
  </p>
</div>

---

## What it offers

Two tools for the model:

- `imagegen_create` — generate or edit images in batches. One call takes an array of jobs; each job
  carries a prompt, an optional set of reference images, and its own output target. Jobs with
  reference images route to the editing endpoint, the rest to generation. You do not pick the
  endpoint yourself.
- `imagegen_info` — parameter reference, output-path rules, and Markdown display conventions for this
  plugin. Read it when you are unsure how to lay out generated images in a reply.

Three capabilities that the MCP transport cannot provide:

- **Background jobs.** A large batch can run as a `ctx.jobs` job: the agent keeps working, reads
  progress with `job_output`, and cancels with `job_kill`. A finished job reports once through its
  own completion notice.
- **Markdown image output.** Each generated image is saved to disk and reported as a file path with
  size, followed by a Markdown image reference `![name](<path>)`. The user opens the image by
  clicking the Markdown link.
- **Configuration card.** Credentials live in the credential store, not in composed YAML, and
  editing them does not need a restart.

## Install

```shell
dsh plugin --profile <profile> add dsh-chatgpt2api-imagegen
```

## Compatibility

Requires DSH `^0.2.3-alpha.4 || ^0.3.0-rc.1 || ^0.4.0-alpha.1`. The `engines.dsh` field decides compatibility by itself; the
`@deepseek-ai/dsh*` peer ranges are ignored while it is present.

The upstream is [chatgpt2api](https://github.com/zlZayn/chatgpt2api-go) `>= 2.2`. Two facts about it
shape this plugin's contract:

- **One image model name, configurable on the server.** `auto` is the recommended value: the server
  substitutes its configured model before validating, so `auto` adapts to whatever it runs.
- **Five aspect ratios only**: `1:1`, `4:3`, `3:4`, `16:9`, `9:16`. Any other ratio is matched to the
  nearest one, so a request for `3:2` silently becomes something else.
- **Pixels are decided by the server on the web route.** There, `aspect_ratio` is the only shape
  control that reaches the upstream: `size` is converted server-side into the nearest of the five
  ratios (not exact pixels, and non-square sizes are not stretched), and `resolution` is a legacy
  parameter that does not change pixel dimensions. On the Codex route the upstream receives `size`
  and ignores `ratio`.

Response frames are read in the envelope shape `{"object":"image.generation.result","data":[…]}` that
versions ≥ 2.1 emit.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `apiKeyRef` | `CHATGPT2API_API_KEY` | Credential name, not the secret itself |
| `baseUrl` | `http://127.0.0.1:3000/v1` | Upstream endpoint |
| `outputRoot` | `dshPath('data', 'imagegen', 'output')` | Where images land |
| `maxGlobalConcurrency` | `4` | In-flight upstream requests, process-wide |
| `timeoutMs` | `600000` | Per-request budget |
| `maxRequestBytes` | `48 MiB` | Upstream JSON request body limit (references + base64), checked before sending |

The global concurrency of `4` is deliberate. Light requests tolerate far more — twelve ran clean in
testing — but an image-edit request carrying several real reference images can reach 7 MB and already
fails with a 524 at concurrency 3. The conclusion from light requests does not carry over to heavy ones.

Per-job values (`model`, `ratio`, `resolution`, `size`, `n`, `output`, `animated`) live on each job, not
at the top level: a second set of defaults would duplicate the job schema and leave the merge rule
unenforceable, since the DSH parameter DSL has no `dependentRequired`.

`n` is capped at 4 (an upstream limit, checked before the request is sent). Reference images are
capped at 16 by the plugin as a safety bound and resolved one at a time against `maxRequestBytes`
before base64 encoding: local files are sized by `stat` first and an over-budget reference is
rejected without reading further files. Upstream 2.2 itself has no count limit — it only omits its
`prepare` precheck field above two attachments and still sends the full list — so more than two
heavy references still get the soft advice to lower `concurrency`.

## Development

```shell
pnpm install --config.node-linker=hoisted
pnpm run typecheck
pnpm run build
pnpm run test
pnpm run check
```

## License

[MIT](LICENSE)
