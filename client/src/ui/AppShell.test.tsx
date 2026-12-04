import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AppShell } from './AppShell';

afterEach(cleanup);

function chooseFeature(title: string) {
  const card = screen
    .getAllByRole('button')
    .find(
      (button) =>
        button.classList.contains('feature-card') && button.textContent?.includes(title)
    );
  if (!card) throw new Error(`Feature card not found: ${title}`);
  fireEvent.click(card);
}

describe('DataShadow privacy-first feature flows', () => {
  it('presents the three supported synthetic features', () => {
    render(<AppShell />);

    expect(
      screen.getByRole('heading', { name: /what would you like to do/i })
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /health risk check/i })).toBeVisible();
    expect(screen.getByRole('button', { name: /loan pre-eligibility/i })).toBeVisible();
    expect(
      screen.getByRole('button', { name: /bmi & budget calculator/i })
    ).toBeVisible();
  });

  it('shows live sensitivity badges and separate consent toggles', () => {
    render(<AppShell />);
    chooseFeature('Health Risk Check');

    expect(
      screen.getAllByLabelText(/L3: Highly sensitive information/i).length
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole('checkbox', { name: 'Allow Health insights' })
    ).not.toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'Allow Financial insights' })
    ).not.toBeChecked();
    expect(screen.getByText(/live classification/i)).toBeVisible();
  });

  it('explains that the BMI and budget tool makes no network requests', () => {
    render(<AppShell />);
    chooseFeature('BMI & Budget Calculator');

    expect(screen.getByText(/never sends a request/i)).toBeVisible();
    expect(
      screen.getAllByLabelText(/L3: Highly sensitive information/i).length
    ).toBeGreaterThan(0);
  });

  it('requires review before a user can execute a flow', () => {
    render(<AppShell />);
    chooseFeature('Loan Pre-Eligibility');

    expect(
      screen.getByRole('button', { name: /review privacy decision/i })
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /run this feature/i })
    ).not.toBeInTheDocument();
  });

  it('shows the offline banner immediately when connectivity is unavailable', () => {
    const wasOnline = window.navigator.onLine;
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: false
    });
    try {
      render(<AppShell />);
      expect(screen.getByText(/On-device features remain available/i)).toBeVisible();
    } finally {
      Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        value: wasOnline
      });
    }
  });
});
