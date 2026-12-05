import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as guard from '../guard';
import { AppShell } from './AppShell';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

  it('surfaces session 404 errors without retrying infinitely and keeps consent off', async () => {
    const guardedFetchSpy = vi
      .spyOn(guard, 'guardedFetch')
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }));

    render(<AppShell />);
    chooseFeature('Health Risk Check');

    const healthConsent = screen.getByRole('checkbox', {
      name: 'Allow Health insights'
    });
    expect(healthConsent).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /review privacy decision/i }));

    await waitFor(() => {
      expect(
        screen.getByText('Could not create an anonymous session (404).')
      ).toBeVisible();
    });
    expect(guardedFetchSpy).toHaveBeenCalledTimes(1);
    expect(guardedFetchSpy).toHaveBeenCalledWith('/api/v1/sessions', { method: 'POST' });
    expect(healthConsent).not.toBeChecked();
  });

  it('reports invalid non-JSON session responses clearly', async () => {
    const guardedFetchSpy = vi
      .spyOn(guard, 'guardedFetch')
      .mockResolvedValueOnce(new Response('<html>fallback</html>', { status: 200 }));

    render(<AppShell />);
    chooseFeature('Health Risk Check');
    fireEvent.click(screen.getByRole('button', { name: /review privacy decision/i }));

    await waitFor(() => {
      expect(
        screen.getByText('The anonymous session endpoint returned an invalid response.')
      ).toBeVisible();
    });
    expect(guardedFetchSpy).toHaveBeenCalledTimes(1);
  });

  it('reports session network reachability failures without retrying infinitely', async () => {
    const guardedFetchSpy = vi
      .spyOn(guard, 'guardedFetch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<AppShell />);
    chooseFeature('Loan Pre-Eligibility');
    fireEvent.click(screen.getByRole('button', { name: /review privacy decision/i }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Could not reach the anonymous session service. Verify that the API is running and routed at /api/v1.'
        )
      ).toBeVisible();
    });
    expect(guardedFetchSpy).toHaveBeenCalledTimes(1);
  });
});
