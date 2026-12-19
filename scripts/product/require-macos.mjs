// Run before creating, removing or downloading any native build inputs.
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error(`Alcor requires macOS on Apple Silicon (darwin-arm64), got ${process.platform}-${process.arch}`)
}
