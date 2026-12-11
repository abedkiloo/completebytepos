import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import Login from './Login';
import { fetchSetupStatus } from '../../utils/setupStatus';
import { authAPI, installAPI } from '../../services/api';

jest.mock('../../utils/setupStatus', () => ({
  fetchSetupStatus: jest.fn(),
}));

jest.mock('../../services/api', () => ({
  authAPI: { login: jest.fn() },
  installAPI: { branding: jest.fn() },
}));

jest.mock('../../utils/roleAccess', () => ({
  persistMeResponse: jest.fn(),
}));

describe('Login landing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchSetupStatus.mockResolvedValue({ installed: true, needs_install: false });
    installAPI.branding.mockResolvedValue({ data: {} });
  });

  it('shows the product landing beside the sign-in form', async () => {
    render(<Login />);

    expect(await screen.findByRole('heading', { name: /sign in/i })).toBeInTheDocument();
    expect(screen.getByTestId('login-landing')).toBeInTheDocument();
    expect(
      screen.getAllByText(/run the counter, the stock, and the close/i).length
    ).toBeGreaterThan(0);
    expect(await screen.findByLabelText(/username/i)).toBeInTheDocument();
    expect(screen.getAllByText('Omuwenga Suppliers').length).toBeGreaterThan(0);
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /show password/i })).toBeInTheDocument();
  });

  it('enables submit once username and password are filled', async () => {
    render(<Login />);
    const username = await screen.findByLabelText(/username/i);
    const password = screen.getByLabelText(/^password$/i);

    fireEvent.change(username, { target: { value: 'cashier1' } });
    fireEvent.change(password, { target: { value: 'secret' } });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^sign in$/i })).toBeEnabled();
    });
    expect(authAPI.login).not.toHaveBeenCalled();
  });

  it('shows the password when the eye button is pressed', async () => {
    render(<Login />);
    const password = await screen.findByLabelText(/^password$/i);
    fireEvent.change(password, { target: { value: 'secret' } });
    expect(password).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: /show password/i }));
    expect(password).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: /hide password/i }));
    expect(password).toHaveAttribute('type', 'password');
  });

  it('shows the configured client name and logo on the landing page', async () => {
    installAPI.branding.mockResolvedValue({
      data: {
        store_name: 'Koola Byte POS',
        logo_url: '/media/receipt/koola.png',
        tagline: 'Smart Retail',
      },
    });

    render(<Login />);

    expect(await screen.findByText('KOOLA BYTE POS')).toBeInTheDocument();
    expect(screen.getAllByText('Smart Retail').length).toBeGreaterThan(0);
    const logos = screen.getAllByRole('img', { name: 'Koola Byte POS' });
    expect(logos.length).toBeGreaterThan(0);
    expect(logos[0]).toHaveAttribute('src', '/media/receipt/koola.png');
  });
});
