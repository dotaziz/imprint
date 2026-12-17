const symbols: Record<string, string> = {
  times: '×', cdot: '·', div: '÷', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', infty: '∞', to: '→', rightarrow: '→',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', Sigma: 'Σ', omega: 'ω', Omega: 'Ω',
  sum: 'Σ', int: '∫', partial: '∂', ldots: '…', cdots: '⋯',
};
const superscript: Record<string, string> = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '-': '⁻', '+': '⁺', n: 'ⁿ' };
const group = String.raw`\{([^{}]*)\}`;

const wrap = (part: string) => /[\s+\-*/=×·]/.test(part.trim()) ? `(${part})` : part;
const raise = (power: string) => [...power].every(c => c in superscript) ? [...power].map(c => superscript[c]).join('') : `^(${power})`;

function plain(tex: string): string {
  let text = tex;
  // Innermost groups first, so nested fractions and roots come out whole.
  for (let i = 0; i < 4; i++) {
    text = text
      .replace(new RegExp(String.raw`\\[dt]?frac\s*${group}\s*${group}`, 'g'), (_m, a: string, b: string) => `${wrap(a)}/${wrap(b)}`)
      .replace(new RegExp(String.raw`\\sqrt\s*${group}`, 'g'), (_m, a: string) => `√${wrap(a)}`);
  }
  return text
    .replace(/\^\{([^{}]*)\}|\^(\w)/g, (_m, a: string | undefined, b: string | undefined) => raise(a ?? b ?? ''))
    .replace(/_\{([^{}]*)\}/g, '$1').replace(/_(\w)/g, '$1')
    .replace(/\\left|\\right|\\[,;! ]/g, '')
    .replace(/\\([a-zA-Z]+)/g, (_m, name: string) => symbols[name] ?? name)
    .replace(/[{}]/g, '');
}

/** Text with its $...$ and $$...$$ math written as plain characters, for places that show only text, such as a search row. */
export function plainMath(text: string): string {
  return text.replace(/\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g, (_m, display: string | undefined, inline: string | undefined) => plain(display ?? inline ?? ''));
}
