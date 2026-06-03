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
import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';
import { scaffolderActionsExtensionPoint } from '@backstage/plugin-scaffolder-node';
import { createWaitForApprovalAction } from './actions/waitForApproval';

/**
 * @public
 * The Approvals module for the Scaffolder Backend.
 *
 * Registers the `scaffolder:wait:approval` action which enables
 * gated workflows that pause and wait for external approval.
 *
 * Requires `scaffolder.EXPERIMENTAL_approvals.enabled: true` in app-config
 * for the approval gate to actually suspend the workflow. Without this flag,
 * the step logs a warning and continues without pausing.
 */
export const scaffolderModuleApprovals = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'approvals',
  register(reg) {
    reg.registerInit({
      deps: {
        scaffolder: scaffolderActionsExtensionPoint,
        config: coreServices.rootConfig,
      },
      async init({ scaffolder, config }) {
        const enabled =
          config.getOptionalBoolean(
            'scaffolder.EXPERIMENTAL_approvals.enabled',
          ) ?? false;

        scaffolder.addActions(createWaitForApprovalAction({ enabled }));
      },
    });
  },
});
