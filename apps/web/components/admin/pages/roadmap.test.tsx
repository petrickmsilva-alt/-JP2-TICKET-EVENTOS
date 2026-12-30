// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RoadmapPage } from './roadmap';

afterEach(cleanup);

describe('RoadmapPage', () => {
  it('presents the four roadmap modules with name, objective, planned features and real state', () => {
    render(<RoadmapPage />);
    for (const name of ['Relatórios', 'Notificações', 'Configurações', 'Suporte']) {
      expect(screen.getByRole('heading', { name })).toBeTruthy();
    }
    // every module carries the honest "Não implementado" state, never "Disponível"
    const badges = screen.getAllByText('Não implementado');
    expect(badges.length).toBe(4);
    // each module states what exists today (never invented)
    expect(screen.getByText(/Relatórios operacionais por escopo/)).toBeTruthy();
  });
});
