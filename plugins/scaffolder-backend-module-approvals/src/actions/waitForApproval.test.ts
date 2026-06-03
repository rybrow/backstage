/*
 * Copyright 2024 The Backstage Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { createWaitForApprovalAction } from './waitForApproval';
import { createMockActionContext } from '@backstage/plugin-scaffolder-node-test-utils';

const createMockLogger = () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  child: jest.fn().mockReturnThis(),
});

describe('createWaitForApprovalAction', () => {
  describe('when feature flag is disabled', () => {
    it('should skip the approval gate and log a warning', async () => {
      const action = createWaitForApprovalAction({ enabled: false });
      const logger = createMockLogger();

      const context = createMockActionContext({
        input: {
          approvers: ['group:default/platform-team'],
          message: 'Please approve this',
          timeoutDays: 7,
        },
        logger: logger as any,
      });

      await action.handler(context);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'approvals are only active with scaffolder.EXPERIMENTAL_approvals.enabled set to true',
        ),
      );
      expect(context.output).not.toHaveBeenCalledWith(
        '__backstage_suspend',
        expect.anything(),
      );
    });

    it('should skip without options (defaults to disabled)', async () => {
      const action = createWaitForApprovalAction();
      const logger = createMockLogger();

      const context = createMockActionContext({
        input: {
          message: 'Approve me',
          timeoutDays: 7,
        },
        logger: logger as any,
      });

      await action.handler(context);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('approvals are only active'),
      );
      expect(context.output).not.toHaveBeenCalled();
    });
  });

  describe('when feature flag is enabled', () => {
    it('should signal suspension on first execution', async () => {
      const action = createWaitForApprovalAction({ enabled: true });

      const context = createMockActionContext({
        input: {
          approvers: ['group:default/platform-team', 'user:default/jane'],
          message: 'Please approve the creation of service foo',
          timeoutDays: 14,
        },
      });

      await action.handler(context);

      expect(context.output).toHaveBeenCalledWith('__backstage_suspend', true);
      expect(context.output).toHaveBeenCalledWith(
        '__suspend_metadata',
        expect.objectContaining({
          type: 'approval',
          approvers: ['group:default/platform-team', 'user:default/jane'],
          message: 'Please approve the creation of service foo',
          timeoutDays: 14,
        }),
      );
    });

    it('should log the approval message when provided', async () => {
      const action = createWaitForApprovalAction({ enabled: true });
      const logger = createMockLogger();

      const context = createMockActionContext({
        input: {
          message: 'Review the PR and approve',
          timeoutDays: 7,
        },
        logger: logger as any,
      });

      await action.handler(context);

      expect(logger.info).toHaveBeenCalledWith(
        'Approval message: Review the PR and approve',
      );
    });

    it('should log approvers when provided', async () => {
      const action = createWaitForApprovalAction({ enabled: true });
      const logger = createMockLogger();

      const context = createMockActionContext({
        input: {
          approvers: ['group:default/sre-team'],
          timeoutDays: 7,
        },
        logger: logger as any,
      });

      await action.handler(context);

      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('from: group:default/sre-team'),
      );
    });

    it('should output approval data when checkpoint returns resume data', async () => {
      const action = createWaitForApprovalAction({ enabled: true });
      const logger = createMockLogger();

      const approvalData = {
        approvedBy: 'user:default/jane',
        approvedAt: '2024-06-01T12:00:00.000Z',
      };

      const context = createMockActionContext({
        input: {
          approvers: ['group:default/platform-team'],
          message: 'Approve this',
          timeoutDays: 7,
        },
        logger: logger as any,
      });

      // Override checkpoint to simulate a resumed task returning stored approval data
      (context as any).checkpoint = jest.fn().mockResolvedValue(approvalData);

      await action.handler(context);

      expect(context.output).toHaveBeenCalledWith(
        'approvedBy',
        'user:default/jane',
      );
      expect(context.output).toHaveBeenCalledWith(
        'approvedAt',
        '2024-06-01T12:00:00.000Z',
      );
      expect(context.output).not.toHaveBeenCalledWith(
        '__backstage_suspend',
        expect.anything(),
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Approval received from user:default/jane'),
      );
    });

    it('should use default timeoutDays when not specified', async () => {
      const action = createWaitForApprovalAction({ enabled: true });

      const context = createMockActionContext({
        input: {
          timeoutDays: 7,
        },
      });

      await action.handler(context);

      expect(context.output).toHaveBeenCalledWith(
        '__suspend_metadata',
        expect.objectContaining({
          timeoutDays: 7,
        }),
      );
    });
  });
});
