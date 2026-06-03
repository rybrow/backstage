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

import { createTemplateAction } from '@backstage/plugin-scaffolder-node';
import { JsonValue } from '@backstage/types';

/**
 * Options for the wait-for-approval action.
 *
 * @public
 */
export interface CreateWaitForApprovalActionOptions {
  /**
   * Whether the approval gate is active. When false, the step logs a warning
   * and continues without pausing.
   *
   * Controlled by `scaffolder.EXPERIMENTAL_approvals.enabled` in app-config.
   */
  enabled?: boolean;
}

/**
 * Creates a scaffolder action that pauses the workflow and waits for
 * an external approval before continuing.
 *
 * When this action runs, the task will be suspended (status: 'waiting')
 * and won't continue until someone calls the resume endpoint.
 *
 * If `scaffolder.EXPERIMENTAL_approvals.enabled` is not set to `true`,
 * the step will log a warning and continue without pausing.
 *
 * @public
 */
export function createWaitForApprovalAction(
  options?: CreateWaitForApprovalActionOptions,
) {
  const isEnabled = options?.enabled ?? false;

  return createTemplateAction({
    id: 'scaffolder:wait:approval',
    description:
      'Pauses the workflow and waits for an external approval before continuing. ' +
      'The task will be suspended until a user with the appropriate permissions resumes it. ' +
      'Requires scaffolder.EXPERIMENTAL_approvals.enabled to be set to true in app-config.',
    schema: {
      input: {
        approvers: z =>
          z
            .array(z.string(), {
              description:
                'Entity refs of users or groups who are authorized to approve this gate. ' +
                'For example: ["group:default/platform-team", "user:default/jane.smith"]',
            })
            .optional(),
        message: z =>
          z
            .string({
              description:
                'A message to display to users explaining what approval is needed.',
            })
            .optional(),
        timeoutDays: z =>
          z
            .number({
              description:
                'Number of days to wait before auto-cancelling the task. Defaults to 7.',
            })
            .optional()
            .default(7),
      },
      output: {
        approvedBy: z =>
          z
            .string({
              description:
                'The entity ref of the user who approved the task (populated after resume).',
            })
            .optional(),
        approvedAt: z =>
          z
            .string({
              description:
                'ISO timestamp of when the approval was granted (populated after resume).',
            })
            .optional(),
        __backstage_suspend: z =>
          z
            .boolean({ description: 'Internal: signals task suspension.' })
            .optional(),
        __suspend_metadata: z =>
          z.any().optional() as ReturnType<
            typeof z.custom<JsonValue | undefined>
          >,
      },
    },
    async handler(ctx) {
      const { approvers, message, timeoutDays } = ctx.input;

      // If the feature flag is not enabled, skip the approval gate
      if (!isEnabled) {
        ctx.logger.warn(
          'Approval step skipped — approvals are only active with ' +
            'scaffolder.EXPERIMENTAL_approvals.enabled set to true in app-config. ' +
            'Continuing workflow without pausing.',
        );
        return;
      }

      ctx.logger.info(
        `Workflow paused — waiting for approval${
          approvers?.length
            ? ` from: ${approvers.join(', ')}`
            : ' from any authorized user'
        }`,
      );

      if (message) {
        ctx.logger.info(`Approval message: ${message}`);
      }

      // Check if this task has already been resumed (checkpoint contains approval data)
      const resumeData = (await ctx.checkpoint({
        key: 'approval',
        fn: async () => {
          // This function only runs on the first execution.
          // On resume, the checkpoint returns the stored value instead.
          // Return null to signal that we need to suspend.
          return null as unknown as JsonValue;
        },
      })) as { approvedBy?: string; approvedAt?: string } | null;

      if (
        resumeData &&
        typeof resumeData === 'object' &&
        resumeData.approvedBy
      ) {
        // Task was resumed — the approval data was stored by the resume endpoint
        ctx.logger.info(
          `Approval received from ${resumeData.approvedBy} at ${
            resumeData.approvedAt ?? 'unknown'
          }`,
        );
        ctx.output('approvedBy', resumeData.approvedBy);
        ctx.output('approvedAt', resumeData.approvedAt ?? '');
        return;
      }

      // Signal to the workflow runner that this task should be suspended.
      // The runner checks for this output key after step execution.
      ctx.output('__backstage_suspend', true);
      ctx.output('__suspend_metadata', {
        type: 'approval',
        approvers: approvers ?? [],
        message: message ?? '',
        timeoutDays: timeoutDays ?? 7,
      } as unknown as undefined);
    },
  });
}
