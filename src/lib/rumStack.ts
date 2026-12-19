export interface ParsedStackFrame {
  fn: string
  file: string
  line: string
  col: string
}

/** Split a browser error stack (V8, Firefox or Safari format) into its message and frames. */
export function parseStackTrace(stack: string): { message: string; frames: ParsedStackFrame[] } {
  let message = ''
  const frames: ParsedStackFrame[] = []
  for (const line of stack.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    // "at fn (file:line:col)" or "at file:line:col"
    const v8 = trimmed.match(/^at\s+(?:(.+?)\s+\((.+?):(\d+):(\d+)\)|(.+?):(\d+):(\d+))$/)
    if (v8) {
      frames.push({ fn: v8[1] || '(anonymous)', file: v8[2] || v8[5] || '', line: v8[3] || v8[6] || '', col: v8[4] || v8[7] || '' })
      continue
    }
    // "fn@file:line:col"
    const gecko = trimmed.match(/^(.*?)@(.+?):(\d+):(\d+)$/)
    if (gecko) {
      frames.push({ fn: gecko[1] || '(anonymous)', file: gecko[2] || '', line: gecko[3] || '', col: gecko[4] || '' })
      continue
    }
    if (!frames.length && !message) message = trimmed
  }
  return { message, frames }
}

/** Library frames are dimmed in stack views. */
export function isAppFrame(file: string): boolean {
  return !file.includes('node_modules') && !file.includes('.esm-bundler.')
}

export function shortFileName(path: string): string {
  return path.split(/[?#]/)[0]!.split('/').pop() || path
}
