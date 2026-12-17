// Local QA only. Never deploy this build: its public URLs point to loopback.
import { cpSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const env = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'offline',
  SUPABASE_SERVICE_ROLE_KEY: 'offline',
  JOBS_SANDBOX_ENABLED: 'false',
}
for (const task of ['build', 'test:smoke', 'test:shared']) {
  execFileSync('npm', ['run', task], { stdio: 'inherit', env })
  if (task === 'build')
    for (const path of ['public', '.next/static'])
      cpSync(path, `.next/standalone/${path}`, { recursive: true })
}
