import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CollapseIcon, InboxIcon, MenuIcon, PointerIcon } from './icons';

describe('ícones', () => {
  it.each([
    ['MenuIcon', MenuIcon],
    ['InboxIcon', InboxIcon],
    ['CollapseIcon', CollapseIcon],
  ])('%s é um SVG decorativo, com o traço por atributo (nada de style)', (_name, Icon) => {
    const { container } = render(<Icon />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('stroke', 'currentColor');
    expect(svg).toHaveClass('icon');
    expect(container.querySelector('[style]')).toBeNull();
    expect(container.querySelector('path')?.getAttribute('d')).toMatch(/^M/);
  });

  it('PointerIcon é decorativo, preenchido com a cor da pessoa por atributo (nada de style)', () => {
    const { container } = render(<PointerIcon />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('fill', 'currentColor');
    expect(svg).toHaveClass('icon', 'pointer-icon');
    expect(container.querySelector('[style]')).toBeNull();
  });
});
