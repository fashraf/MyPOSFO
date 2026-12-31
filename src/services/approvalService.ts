import { USE_MOCKS } from '@/config/env';
import { api } from './apiClient';
import { HttpError } from './http';
import { currentMockUserId } from './mock/sessionRef';
import { hashPasskey, roleService, userService } from './userService';

/**
 * DIS-01: a manager approves a large discount by entering THEIR OWN passkey (or password) on the till.
 *
 * Root cause of the finding: the approval used to be simulated — after a second it said "approved by Sara Abdullah"
 * for anyone, and the server accepted any discount. Now the server checks the manager (active, holds "Approve
 * discounts", works at this branch, is not the cashier) and returns a token valid for 10 minutes for this rule, this
 * amount and this cashier; the sale is refused without it. The demo (no server) applies the same rules locally.
 */
export interface DiscountApprovalResult {
  token: string;
  approverName: string;
  approverNameAr: string;
}

export const approvalService = {
  async approveDiscount(input: {
    identifier: string; secret: string; discountId: string; amountH: number; branchId: string | null; reason: string;
  }): Promise<DiscountApprovalResult> {
    const pin = /^\d{4}$/.test(input.secret.trim());
    if (!USE_MOCKS) {
      return api.post<DiscountApprovalResult>('/api/approvals/discount', {
        identifier: input.identifier.trim(), passkey: pin ? input.secret.trim() : undefined, password: pin ? undefined : input.secret,
        discountId: input.discountId, amountH: input.amountH, branchId: input.branchId, reason: input.reason,
      });
    }
    const who = input.identifier.trim().toLowerCase();
    const users = await userService.list();
    const approver = users.find((u) => [u.username, u.email, u.phone.replace(/\D/g, '')].some((x) => x && x.toLowerCase() === who));
    const denied = (code: string, en: string) => new HttpError({ status: 403, code, message: en });
    if (!approver || approver.status !== 'active') throw new HttpError({ status: 401, code: 'approval_denied', message: "The manager's details are not correct." });
    if (approver.id === currentMockUserId()) throw denied('self_approval', 'Someone else must approve: you cannot approve your own discount.');
    if (!pin || !approver.passkeyHash || approver.passkeyHash !== (await hashPasskey(input.secret.trim())))
      throw new HttpError({ status: 401, code: 'approval_denied', message: "The manager's details are not correct." });
    const role = (await roleService.list()).find((r) => r.id === approver.roleId);
    if (!role || (role.kind !== 'owner' && !role.permissions.includes('discounts.approve')))
      throw denied('approver_not_allowed', 'This person may not approve discounts.');
    return { token: `demo:${approver.id}:${input.discountId}:${input.amountH}`, approverName: approver.nameEn, approverNameAr: approver.nameAr };
  },
};
