import { memo, type ReactNode } from "react";

/**
 * Small, dependency-free TeX renderer for rich-message math blocks
 * (`language: "math"`). It covers the notation bots actually use in chat
 * formulas: fractions, roots, superscripts/subscripts, greek letters,
 * operators, sums/integrals and \text{...}. Unknown commands render as their
 * literal name so a formula never disappears.
 */

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ",
  tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  cdot: "·", times: "×", div: "÷", pm: "±", mp: "∓", ast: "∗",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡",
  infty: "∞", partial: "∂", nabla: "∇", sum: "∑", prod: "∏", int: "∫",
  rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", Rightarrow: "⇒", Leftarrow: "⇐",
  in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", cup: "∪", cap: "∩",
  forall: "∀", exists: "∃", emptyset: "∅", angle: "∠", degree: "°", percent: "%",
  sin: "sin", cos: "cos", tan: "tan", cot: "cot", log: "log", ln: "ln", exp: "exp",
  lim: "lim", max: "max", min: "min", gcd: "gcd", mod: "mod",
  quad: "\u2003", qquad: "\u2003\u2003", ",": "\u2009", ";": "\u2005", ":": "\u2005", " ": " ", "!": "",
};

type Node = ReactNode;

function findGroupEnd(tex: string, start: number): number {
  // start points at '{'
  let depth = 0;
  for (let i = start; i < tex.length; i += 1) {
    if (tex[i] === "\\") {
      i += 1;
      continue;
    }
    if (tex[i] === "{") depth += 1;
    else if (tex[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function readArg(tex: string, index: number): { arg: string; next: number } {
  let i = index;
  while (i < tex.length && /\s/.test(tex[i])) i += 1;
  if (i >= tex.length) return { arg: "", next: i };
  if (tex[i] === "{") {
    const end = findGroupEnd(tex, i);
    if (end < 0) return { arg: tex.slice(i + 1), next: tex.length };
    return { arg: tex.slice(i + 1, end), next: end + 1 };
  }
  if (tex[i] === "\\") {
    let j = i + 1;
    while (j < tex.length && /[A-Za-z]/.test(tex[j])) j += 1;
    if (j === i + 1) j += 1;
    return { arg: tex.slice(i, j), next: j };
  }
  return { arg: tex[i], next: i + 1 };
}

function parseTex(tex: string, keyPrefix: string): Node[] {
  const out: Node[] = [];
  let i = 0;
  let plain = "";
  let key = 0;
  const flush = () => {
    if (!plain) return;
    // Lightweight variable styling: single latin letters and greek letters
    // read as math variables; numbers/operators stay upright.
    const parts = plain.split(/([A-Za-zα-ωΑ-Ω])/);
    parts.forEach((part, index) => {
      if (!part) return;
      if (/^[A-Za-zα-ωΑ-Ω]$/.test(part)) {
        out.push(<i key={`${keyPrefix}-${key++}-${index}`} className="math-var">{part}</i>);
      } else {
        out.push(<span key={`${keyPrefix}-${key++}-${index}`}>{part}</span>);
      }
    });
    plain = "";
  };
  while (i < tex.length) {
    const ch = tex[i];
    if (ch === "\\") {
      let j = i + 1;
      while (j < tex.length && /[A-Za-z]/.test(tex[j])) j += 1;
      const cmd = j === i + 1 ? tex.slice(i + 1, i + 2) : tex.slice(i + 1, j);
      const nextIndex = j === i + 1 ? i + 2 : j;
      if (cmd === "\\") {
        flush();
        out.push(<br key={`${keyPrefix}-${key++}`} />);
        i = nextIndex;
        continue;
      }
      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        flush();
        const a = readArg(tex, nextIndex);
        const b = readArg(tex, a.next);
        out.push(
          <span key={`${keyPrefix}-frac-${key++}`} className="math-frac">
            <span className="math-frac-num">{parseTex(a.arg, `${keyPrefix}-n${key}`)}</span>
            <span className="math-frac-den">{parseTex(b.arg, `${keyPrefix}-d${key}`)}</span>
          </span>,
        );
        i = b.next;
        continue;
      }
      if (cmd === "sqrt") {
        flush();
        const a = readArg(tex, nextIndex);
        out.push(
          <span key={`${keyPrefix}-sqrt-${key++}`} className="math-sqrt">
            <span className="math-sqrt-sign">√</span>
            <span className="math-sqrt-body">{parseTex(a.arg, `${keyPrefix}-s${key}`)}</span>
          </span>,
        );
        i = a.next;
        continue;
      }
      if (cmd === "text" || cmd === "mathrm" || cmd === "operatorname") {
        flush();
        const a = readArg(tex, nextIndex);
        out.push(<span key={`${keyPrefix}-text-${key++}`} className="math-text">{a.arg}</span>);
        i = a.next;
        continue;
      }
      if (cmd === "left" || cmd === "right") {
        i = nextIndex;
        continue;
      }
      if (cmd in SYMBOLS) {
        plain += SYMBOLS[cmd];
      } else {
        plain += cmd;
      }
      i = nextIndex;
      continue;
    }
    if (ch === "^" || ch === "_") {
      flush();
      const isSup = ch === "^";
      const a = readArg(tex, i + 1);
      const Tag = isSup ? "sup" : "sub";
      out.push(<Tag key={`${keyPrefix}-${isSup ? "sup" : "sub"}-${key++}`}>{parseTex(a.arg, `${keyPrefix}-script${key}`)}</Tag>);
      i = a.next;
      continue;
    }
    if (ch === "{") {
      const end = findGroupEnd(tex, i);
      if (end < 0) {
        plain += tex.slice(i + 1);
        break;
      }
      flush();
      out.push(<span key={`${keyPrefix}-grp-${key++}`}>{parseTex(tex.slice(i + 1, end), `${keyPrefix}-g${key}`)}</span>);
      i = end + 1;
      continue;
    }
    if (ch === "}") {
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      plain += " ";
      i += 1;
      continue;
    }
    plain += ch;
    i += 1;
  }
  flush();
  return out;
}

export const MathFormula = memo(function MathFormula({ tex }: { tex: string }) {
  const nodes = parseTex(tex, "m");
  return <span className="rich-message-math-formula">{nodes}</span>;
});
