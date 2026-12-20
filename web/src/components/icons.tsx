/**
 * Ícones de traço, desenhados aqui (sem biblioteca). São decorativos: quem dá
 * o nome é o botão (`aria-label`). Cor e traço vão por atributo do SVG, não
 * por `style`, para passar na CSP estrita do HTML.
 */
function StrokeIcon({ d }: { d: string }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

/**
 * A seta do ponteiro de outra pessoa no quadro (presença). Preenchida com a cor
 * da pessoa (`currentColor`, por classe) e contornada de branco, para aparecer
 * sobre qualquer cartão.
 */
export function PointerIcon() {
  return (
    <svg
      className="icon pointer-icon"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="#ffffff"
      strokeWidth={1.5}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 3l14 7-6 1.8L10.5 19z" />
    </svg>
  );
}

/** Três traços: abre o menu lateral. */
export function MenuIcon() {
  return <StrokeIcon d="M4 6h16M4 12h16M4 18h16" />;
}

/** Caixa de entrada (bandeja): o deck recolhido. */
export function InboxIcon() {
  return <StrokeIcon d="M3 13l3-8h12l3 8v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 13h5l1.5 2.5h5L16 13h5" />;
}

/** Duas setas para a esquerda: recolhe o deck. */
export function CollapseIcon() {
  return <StrokeIcon d="M11 17l-5-5 5-5M18 17l-5-5 5-5" />;
}
