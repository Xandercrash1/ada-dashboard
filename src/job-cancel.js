'use strict';
// Cancelling agent jobs (Agent Jobs & Cancellation Contract §3). Shared by DELETE /api/agent/jobs/:jobId
// and the routes that delete or clear a session.

// Marks a running job cancelled and kills its child process / in-flight fetch. A finished job is left as is.
function cancelJob(job, sessionActiveJob) {
  if (!job || job.status !== 'running') return job;
  job.status = 'cancelled';
  job.finishedAt = new Date().toISOString();
  const ctrl = job._ctrl;
  if (ctrl) {
    ctrl.cancelled = true;
    if (typeof ctrl.kill === 'function') {
      try { ctrl.kill(); } catch (e) { /* best-effort — the process/fetch may already be gone */ }
    }
  }
  if (sessionActiveJob.get(job.sessionId) === job.id) sessionActiveJob.delete(job.sessionId);
  return job;
}

// Cancels whatever is running for a session, if anything.
function cancelSessionJob(sessionId, jobs, sessionActiveJob) {
  return cancelJob(jobs.get(sessionActiveJob.get(sessionId)), sessionActiveJob);
}

module.exports = { cancelJob, cancelSessionJob };
