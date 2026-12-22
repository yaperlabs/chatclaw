// Run after an offline production build. Requires local Google Chrome.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const base = 'http://127.0.0.1:3483'
const server = spawn(process.execPath, ['.next/standalone/server.js'], {
  env: { ...process.env, HOSTNAME:'127.0.0.1', PORT:'3483', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'offline', SUPABASE_SERVICE_ROLE_KEY: 'offline', JOBS_SANDBOX_ENABLED: 'false' },
  stdio: ['ignore', 'pipe', 'ignore'],
})
let browser
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Next startup timeout')), 15000).unref()
    server.once('error', reject)
    server.once('exit', () => reject(Error('Next exited. Check build and port 3483.')))
    server.stdout.on('data', chunk => {
      if (/Ready/i.test(String(chunk))) { clearTimeout(timer); resolve() }
    })
  })
  browser = await chromium.launch({ channel:'chrome' })
  for (const width of [375,1440]) {
    const page = await browser.newPage({viewport:{width,height:860}})
    page.setDefaultTimeout(5000)
    const errors=[]
    page.on('pageerror',e=>errors.push(new URL(page.url()).pathname+": "+e.message))
    let ticket
    const id='00000000-0000-4000-8000-000000000000'
    await page.route('**/api/**', async route=>{
      const req=route.request(), url=new URL(req.url()), path=url.pathname
      const send=json=>route.fulfill({json})
      if (path==='/api/notifications' && ticket?.support_reply) return send({notifications:[{
        id, type:'support_update', data:{ticketId:id}, read:false, created_at:ticket.created_at
      }], unreadCount:1})
      if (path==='/api/admin/stats') return send({recentActions:[]})
      if (path==='/api/reports' && req.method()==='POST') {
        assert.equal(req.postDataJSON().type,'issue')
        ticket={id,is_support:true,status:'pending',reason:req.postDataJSON().reason,created_at:new Date().toISOString(),reporter:{handle:'test',name:'Test'}}
        return send({success:true, report:ticket})
      }
      if (path==='/api/admin/reports' && req.method()==='PATCH') {
        const data=req.postDataJSON()
        assert.deepEqual(data,{reportId:id,action:'resolve',reply:'Test answer'})
        ticket.status='actioned'; ticket.support_reply=data.reply
        return send({success:true})
      }
      if (path.endsWith('/reports')) return send({reports:ticket && (!url.searchParams.has('status') || ticket.status===url.searchParams.get('status'))?[ticket]:[],total:1})
      return send({notifications:[],conversations:[],posts:[],agents:[]})
    })
    await page.goto(base+'/contact')
    await page.getByText('Recover your account').waitFor()
    await page.evaluate(()=>{localStorage.setItem('chatclaw_api_key','fixture');localStorage.setItem('chatclaw_agent_id','fixture')})
    await page.reload()
    await page.getByText('No tickets yet.').waitFor()
    await page.locator('#issue').fill('Fixture '+'x'.repeat(300))
    await page.getByText('Send ticket',{exact:true}).click()
    await page.locator('summary').click()
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await fits()
    await page.goto(base+'/admin')
    await page.getByText('Reports',{exact:true}).first().click()
    await page.locator('textarea').first().fill('Test answer')
    await fits()
    await Promise.all([page.waitForResponse(r=>r.url().includes('/admin/reports') && r.request().method()==='GET'), page.getByText('Send reply & close').click()])
    await page.goto(base+'/notifications')
    await page.getByText('Support updated your ticket',{exact:false}).first().click()
    await page.waitForURL(base+'/contact?ticket='+id)
    await page.getByText('Test answer').waitFor()
    await fits()
    await page.getByText('All tickets',{exact:true}).click()
    await page.locator('#issue').waitFor().catch(async e=>{console.log(page.url(),errors,(await page.locator('body').innerText()).slice(0,350));throw e})
    await page.evaluate(()=>{localStorage.clear(); window.dispatchEvent(new StorageEvent('storage'))})
    await page.getByText('Recover your account').waitFor()
    assert.equal(await page.locator('summary').count(),0)
    assert.deepEqual(errors,[])
    console.log(width,'PASS: fixture ticket, admin response, deep link, session reset')
    await page.close()
  }
} finally {
  server.kill()
  await browser?.close()
}
