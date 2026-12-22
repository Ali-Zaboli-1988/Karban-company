import { ApplicationsController } from '../applications/applications.controller.js';
import { CandidatesController } from '../candidates/candidates.controller.js';
import { CompaniesController } from '../companies/companies.controller.js';

function metadata(controller: object, methodName: string, key: string): unknown {
  const handler = (controller as Record<string, unknown>)[methodName];
  if (typeof handler !== 'function') throw new Error(`Missing controller method: ${methodName}`);
  return Reflect.getMetadata(key, handler);
}

describe('private-file HTTP rate limits', () => {
  it('limits signed download URL issuance to 20 requests per minute', () => {
    const routes: Array<[object, string]> = [
      [CandidatesController.prototype, 'downloadResume'],
      [CompaniesController.prototype, 'downloadVerificationDocument'],
      [ApplicationsController.prototype, 'resumeForApplication'],
    ];

    for (const [controller, method] of routes) {
      expect(metadata(controller, method, 'THROTTLER:LIMITdefault')).toBe(20);
      expect(metadata(controller, method, 'THROTTLER:TTLdefault')).toBe(60_000);
    }
  });

  it('keeps upload intent and completion endpoints at five requests per minute', () => {
    const routes: Array<[object, string]> = [
      [CandidatesController.prototype, 'createResumeUpload'],
      [CandidatesController.prototype, 'completeResumeUpload'],
      [CompaniesController.prototype, 'createVerificationDocumentUpload'],
      [CompaniesController.prototype, 'completeVerificationDocumentUpload'],
    ];

    for (const [controller, method] of routes) {
      expect(metadata(controller, method, 'THROTTLER:LIMITdefault')).toBe(5);
      expect(metadata(controller, method, 'THROTTLER:TTLdefault')).toBe(60_000);
    }
  });
});
