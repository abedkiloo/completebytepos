import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import PayrollPage from './PayrollPage';
import { payrollAPI } from '../../services/api';

jest.mock('../../services/api', () => ({
  payrollAPI: {
    listRuns: jest.fn(),
    listComponents: jest.fn(),
    seedComponents: jest.fn(),
    updateComponent: jest.fn(),
    getSettings: jest.fn(),
    myPayslips: jest.fn(),
    myPay: jest.fn(),
    createRun: jest.fn(),
    calculateRun: jest.fn(),
    submitRun: jest.fn(),
    approveRun: jest.fn(),
    rejectRun: jest.fn(),
    cancelRun: jest.fn(),
    runPayslips: jest.fn(),
    runSummary: jest.fn(),
    updateSettings: jest.fn(),
    payslipPdf: jest.fn(),
    myPayslipPdf: jest.fn(),
  },
}));

jest.mock('../../utils/toast', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

describe('PayrollPage', () => {
  beforeEach(() => {
    localStorage.setItem(
      'permissions',
      JSON.stringify([{ module: 'payroll', action: 'view', name: 'payroll.view' }])
    );
    localStorage.setItem('user', JSON.stringify({ is_superuser: false }));
    localStorage.setItem('profile', JSON.stringify({ role: 'admin' }));
    payrollAPI.listRuns.mockResolvedValue({ data: { results: [] } });
    payrollAPI.listComponents.mockResolvedValue({
      data: {
        results: [
          {
            id: 1,
            code: 'BASIC',
            name: 'Basic salary',
            kind: 'earning',
            calculation_type: 'fixed',
            is_statutory: false,
            is_active: true,
          },
        ],
      },
    });
    payrollAPI.getSettings.mockResolvedValue({
      data: {
        currency: 'KES',
        pay_day: 28,
        prorate_mid_join: true,
        min_month_days: 28,
        statutory_enabled: false,
        include_appraisal_bonus: true,
        include_sales_commission: true,
        sales_commission_template: {
          scheme: 'daily_bands',
          bands: [
            { min: '0', max: '12499.99', commission: '0' },
            { min: '12500', max: '19999.99', commission: '500' },
          ],
          transport: { min_sales: '5000', amount: '200' },
        },
        letterhead_line: '',
      },
    });
    payrollAPI.myPayslips.mockResolvedValue({ data: [] });
    payrollAPI.myPay.mockResolvedValue({ data: { linked: false } });
  });

  test('view_own manager sees empty payslip message not blank page', async () => {
    localStorage.setItem(
      'permissions',
      JSON.stringify([{ module: 'payroll', action: 'view_own', name: 'payroll.view_own' }])
    );
    localStorage.setItem('user', JSON.stringify({ is_superuser: false }));
    localStorage.setItem('profile', JSON.stringify({ role: 'manager' }));
    render(<PayrollPage />);
    expect(await screen.findByText(/Payroll has not been run yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New run/i })).not.toBeInTheDocument();
  });

  test('renders payroll header and tabs', async () => {
    render(<PayrollPage />);
    expect(await screen.findByText('Payroll')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /New run/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(payrollAPI.listRuns).toHaveBeenCalled();
    });
  });

  test('corrected: create permission alone opens New run UI', async () => {
    localStorage.setItem(
      'permissions',
      JSON.stringify([{ module: 'payroll', action: 'create', name: 'payroll.create' }])
    );
    localStorage.setItem('user', JSON.stringify({ is_superuser: false }));
    localStorage.setItem('profile', JSON.stringify({ role: 'manager' }));
    render(<PayrollPage />);
    expect(await screen.findByRole('button', { name: /New run/i })).toBeInTheDocument();
  });

  test('corrected: profile role admin opens payroll runs without superuser flag', async () => {
    localStorage.setItem('permissions', JSON.stringify([]));
    localStorage.setItem('user', JSON.stringify({ is_superuser: false }));
    localStorage.setItem('profile', JSON.stringify({ role: 'admin' }));
    render(<PayrollPage />);
    expect(await screen.findByText('Payroll')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /New run/i })).toBeInTheDocument();
  });

  test('corrected: empty calculate guides user to Staff pay', async () => {
    const { toast } = require('../../utils/toast');
    const userEvent = require('@testing-library/user-event').default;
    payrollAPI.listRuns.mockResolvedValue({
      data: {
        results: [{
          id: 8,
          period: '2026-04',
          status: 'draft',
          employee_count: 0,
          gross_total: '0',
          deduction_total: '0',
          net_total: '0',
          can_calculate: true,
          can_submit: false,
          can_approve: false,
          can_cancel: true,
        }],
      },
    });
    payrollAPI.calculateRun.mockResolvedValue({
      data: {
        id: 8,
        period: '2026-04',
        status: 'calculated',
        employee_count: 0,
        gross_total: '0',
        deduction_total: '0',
        net_total: '0',
        can_calculate: true,
        can_submit: false,
        can_approve: false,
        can_cancel: true,
      },
    });
    payrollAPI.runPayslips.mockResolvedValue({ data: [] });
    payrollAPI.runSummary.mockResolvedValue({ data: { by_department: [] } });
    render(<PayrollPage />);
    await userEvent.click(await screen.findByText('2026-04'));
    await userEvent.click(await screen.findByRole('button', { name: /Calculate/i }));
    await waitFor(() => {
      expect(payrollAPI.calculateRun).toHaveBeenCalledWith(8);
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/No payslips|Staff pay|role package/i)
      );
    });
  });
});
