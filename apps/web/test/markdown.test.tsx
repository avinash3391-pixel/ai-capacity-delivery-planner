// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Markdown } from '../src/markdown';

afterEach(cleanup);

describe('assistant markdown', () => {
  it('renders headings, lists with continuation lines, emphasis and identifiers', () => {
    const { container } = render(
      <Markdown
        text={[
          '**Recovery plan** (meets the Dec 17 target):',
          '1. Defer TASK-3',
          '   Why: frees Resource B.',
          '',
          '- **Resource B**: intermediate',
          '- uses `get_team_capacity` and get_team_capacity',
          '_Illustrative mock data._'
        ].join('\n')}
      />
    );
    expect(container.querySelector('p strong')?.textContent).toBe('Recovery plan');
    expect(container.querySelector('ol li')?.innerHTML).toBe('Defer TASK-3<br>Why: frees Resource B.');
    expect(container.querySelectorAll('ul li')).toHaveLength(2);
    expect(container.querySelector('code')?.textContent).toBe('get_team_capacity');
    expect(container.textContent).toContain('and get_team_capacity');
    expect(container.querySelector('em')?.textContent).toBe('Illustrative mock data.');
  });

  it('never turns text into HTML', () => {
    const { container } = render(<Markdown text={'**<img src=x onerror=alert(1)>** <script>alert(1)</script>'} />);
    expect(container.querySelector('img, script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });
});
