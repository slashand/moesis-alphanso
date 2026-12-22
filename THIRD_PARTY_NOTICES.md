# Third-party notices

Moesis and Alphanso are products of Slashand LLC. Each third-party component remains subject to its own license. The [repository ownership notice](LICENSE.txt) describes how those terms relate to Slashand's terms.

For a specific Moesis release, consult the **THIRD-PARTY.md** file shipped with that extension. The [source edition's extension notices](apps/vscode/THIRD-PARTY.md) describe the snapshot in this repository. The [source edition and Marketplace package](README.md#source-edition) have different versions.

## Moesis for VS Code

These components are common to the source edition and Marketplace release 26.1222.2. Paths are relative to the installed extension.

| Component | Use | License | Notice location |
| --- | --- | --- | --- |
| Three.js | Renders the 3D project map | MIT | `media/vendor/three.LICENSE.txt` |
| D3 | Renders project diagrams and maps saved as files | ISC | `media/vendor/d3.LICENSE.txt` |
| TypeScript | Analyzes source code to identify calls between functions | Apache-2.0 | `node_modules/typescript/LICENSE.txt` and `node_modules/typescript/ThirdPartyNoticeText.txt` |

Marketplace release **26.1222.2** also includes **sax 1.6.1** to read Word, Excel and PowerPoint files attached to messages. Its Blue Oak Model License 1.0.0 notice is in `media/vendor/sax.LICENSE.txt`. The 26.1219.3 source snapshot does not include sax.

## Optional voice input

The extension downloads the following components separately when you enable voice input.

| Component | Use | License | Upstream source |
| --- | --- | --- | --- |
| whisper.cpp | Speech recognition runtime | MIT | [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) |
| Whisper base.en | English speech recognition model | MIT | [Whisper model files](https://huggingface.co/ggerganov/whisper.cpp) |

## Alphanso

The Alphanso package has no third-party runtime dependencies.

## Development tools

Visual Studio Code and its Node.js runtime are licensed separately and supplied by the editor.

The workspace lockfile records development dependencies, including type definitions and the VS Code test runner. The extension packaging tool is not part of this source snapshot. TypeScript also ships in the extension for source analysis, as listed above.

## Corrections

If a notice is missing or inaccurate, email <support@slashand.com> or open a [documentation issue](https://github.com/slashand/moesis-alphanso/issues/new?template=documentation.yml). Include the component name and the affected release or source revision.
