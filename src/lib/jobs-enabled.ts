export function sharedJobsEnabled() {
  const override = process.env.JOBS_SANDBOX_ENABLED
  return override === undefined ? process.env.VERCEL_ENV === 'production' : override === 'true'
}
