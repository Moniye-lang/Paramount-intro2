import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import fs from 'fs'
import {
  signJwt,
  verifyJwt,
  getBearerToken,
  hashPassword,
  verifyPassword,
  safeEqualString,
} from './api/_jwt.js'

function applyImagesToMenuData(filePath, updates) {
  let content = fs.readFileSync(filePath, 'utf8')
  let count = 0

  for (const [key, value] of Object.entries(updates)) {
    let baseId = key
    let field = 'image'
    let isNumericField = false

    if (key.endsWith('__name')) {
      baseId = key.replace(/__name$/, '')
      field = 'name'
    } else if (key.endsWith('__price')) {
      baseId = key.replace(/__price$/, '')
      field = 'price'
      isNumericField = true
    } else if (key.endsWith('__priceRange')) {
      baseId = key.replace(/__priceRange$/, '')
      field = 'priceRange'
    } else if (key.endsWith('_2')) {
      baseId = key.replace(/_2$/, '')
      field = 'image2'
    }

    const escapedId = baseId.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')
    const itemBlockRegex = new RegExp(`\\{[^{}]*?id:\\s*["']${escapedId}["'][^{}]*?\\}`)
    const match = content.match(itemBlockRegex)
    if (!match) continue

    let block = match[0]
    let updatedBlock = block

    if (isNumericField) {
      const numericVal = value === '' || value === null || value === undefined ? 'null' : Number(value)
      const valLiteral = numericVal === 'null' || Number.isNaN(numericVal) ? 'null' : String(numericVal)
      const fieldRegex = new RegExp(`(price:\\s*)(?:null|\\d+(?:\\.\\d+)?)`)
      if (fieldRegex.test(block)) {
        updatedBlock = block.replace(fieldRegex, `$1${valLiteral}`)
      } else {
        updatedBlock = block.replace(/(\n\s*\})$/, `\n    price: ${valLiteral},$1`)
      }
    } else if (field === 'priceRange') {
      const rangeStr = String(value || '').trim()
      const fieldRegex = new RegExp(`(\\n?\\s*priceRange:\\s*)["'](?:[^"'\\\\]|\\\\.)*["'],?`)
      if (rangeStr) {
        if (fieldRegex.test(block)) {
          updatedBlock = block.replace(fieldRegex, `$1${JSON.stringify(rangeStr)},`)
        } else {
          updatedBlock = block.replace(/(price:\s*(?:null|\d+(?:\.\d+)?),)/, `$1\n    priceRange: ${JSON.stringify(rangeStr)},`)
        }
      } else if (fieldRegex.test(block)) {
        updatedBlock = block.replace(fieldRegex, '')
      }
    } else {
      const fieldRegex = new RegExp(`(${field}:\\s*)["'](?:[^"'\\\\]|\\\\.)*["']`)
      if (fieldRegex.test(block)) {
        updatedBlock = block.replace(fieldRegex, `$1${JSON.stringify(value || '')}`)
      } else {
        updatedBlock = block.replace(/(name:\s*["'](?:[^"'\\]|\\.)*["'],)/, `$1\n    ${field}: ${JSON.stringify(value || '')},`)
      }
    }

    if (updatedBlock !== block) {
      content = content.replace(block, updatedBlock)
      count++
    }
  }

  fs.writeFileSync(filePath, content, 'utf8')
  return count
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      try {
        resolveBody(body ? JSON.parse(body) : {})
      } catch (err) {
        rejectBody(err)
      }
    })
    req.on('error', rejectBody)
  })
}

function readDevAdmins() {
  const adminsPath = resolve(__dirname, '.paramount-dev-admins.json')
  try {
    if (!fs.existsSync(adminsPath)) return {}
    return JSON.parse(fs.readFileSync(adminsPath, 'utf8') || '{}')
  } catch {
    return {}
  }
}

function writeDevAdmins(admins) {
  const adminsPath = resolve(__dirname, '.paramount-dev-admins.json')
  fs.writeFileSync(adminsPath, JSON.stringify(admins, null, 2), 'utf8')
}

function sanitizeDevAdmins(admins) {
  return Object.values(admins).map(({ username, role, createdAt, createdBy }) => ({
    username,
    role,
    createdAt,
    createdBy,
  }))
}

// Custom dev middleware plugin to handle local JWT auth & menu writes to src/data/menuData.js
function menuSavePlugin() {
  return {
    name: 'paramount-menu-save',
    configureServer(server) {
      server.middlewares.use('/api/auth', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')

        if (req.method === 'GET') {
          const payload = verifyJwt(getBearerToken(req))
          if (!payload) {
            res.statusCode = 401
            res.end(JSON.stringify({ authenticated: false, error: 'Invalid or expired session.' }))
            return
          }
          const admins = readDevAdmins()
          res.end(
            JSON.stringify({
              authenticated: true,
              user: {
                username: payload.username || payload.sub,
                role: payload.role || 'admin',
                isDefaultCreds: Boolean(payload.isDefaultCreds) && Object.keys(admins).length === 0,
              },
              canManageUsers: true,
              admins: sanitizeDevAdmins(admins),
              jwtSecretConfigured: true,
            })
          )
          return
        }

        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end(JSON.stringify({ error: 'Method Not Allowed' }))
          return
        }

        try {
          const body = await readJsonBody(req)
          const action = body.action || 'login'
          const admins = readDevAdmins()

          if (action === 'login') {
            const username = String(body.username || '').trim()
            const password = String(body.password || '')
            const norm = username.toLowerCase()
            let matched = null
            let isDefaultCreds = false

            if (admins[norm] && verifyPassword(password, admins[norm].passwordHash)) {
              matched = { username: admins[norm].username, role: admins[norm].role || 'admin' }
            } else if (
              Object.keys(admins).length === 0 &&
              norm === 'admin' &&
              safeEqualString(password, 'paramount')
            ) {
              matched = { username: 'admin', role: 'admin' }
              isDefaultCreds = true
            }

            if (!matched) {
              res.statusCode = 401
              res.end(JSON.stringify({ error: 'Invalid username or password.' }))
              return
            }

            const { token, expiresAt } = signJwt({
              sub: matched.username,
              username: matched.username,
              role: matched.role,
              isDefaultCreds,
            })

            res.end(
              JSON.stringify({
                token,
                expiresAt,
                user: { ...matched, isDefaultCreds },
                canManageUsers: true,
                admins: sanitizeDevAdmins(admins),
                jwtSecretConfigured: true,
              })
            )
            return
          }

          const session = verifyJwt(getBearerToken(req))
          if (!session) {
            res.statusCode = 401
            res.end(JSON.stringify({ error: 'Session expired. Please sign in again.' }))
            return
          }

          if (action === 'create_admin') {
            const username = String(body.username || '').trim()
            const password = String(body.password || '')
            if (!/^[a-zA-Z0-9._@-]{3,40}$/.test(username)) {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'Username must be 3-40 characters (letters, numbers, ., _, -, @).' }))
              return
            }
            if (password.length < 8) {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'Password must be at least 8 characters.' }))
              return
            }
            if (admins[username.toLowerCase()]) {
              res.statusCode = 409
              res.end(JSON.stringify({ error: `Admin "${username}" already exists.` }))
              return
            }
            admins[username.toLowerCase()] = {
              username,
              passwordHash: hashPassword(password),
              role: 'admin',
              createdAt: new Date().toISOString(),
              createdBy: session.username || session.sub,
            }
            writeDevAdmins(admins)
            res.end(JSON.stringify({ ok: true, admins: sanitizeDevAdmins(admins), bootstrapDisabled: true }))
            return
          }

          if (action === 'change_password') {
            const currentPassword = String(body.currentPassword || '')
            const newPassword = String(body.newPassword || '')
            const currentUsername = String(session.username || session.sub || '').trim()
            const norm = currentUsername.toLowerCase()
            if (newPassword.length < 8) {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'New password must be at least 8 characters.' }))
              return
            }
            const stored = admins[norm]
            const valid = stored
              ? verifyPassword(currentPassword, stored.passwordHash)
              : Object.keys(admins).length === 0 && norm === 'admin' && safeEqualString(currentPassword, 'paramount')

            if (!valid) {
              res.statusCode = 401
              res.end(JSON.stringify({ error: 'Current password is incorrect.' }))
              return
            }
            const record = {
              username: stored?.username || currentUsername,
              passwordHash: hashPassword(newPassword),
              role: 'admin',
              createdAt: stored?.createdAt || new Date().toISOString(),
              createdBy: stored?.createdBy || currentUsername,
            }
            admins[norm] = record
            writeDevAdmins(admins)
            const { token, expiresAt } = signJwt({
              sub: record.username,
              username: record.username,
              role: record.role,
              isDefaultCreds: false,
            })
            res.end(
              JSON.stringify({
                ok: true,
                token,
                expiresAt,
                user: { username: record.username, role: record.role, isDefaultCreds: false },
                admins: sanitizeDevAdmins(admins),
              })
            )
            return
          }

          if (action === 'delete_admin') {
            const target = String(body.username || '').trim()
            const targetNorm = target.toLowerCase()
            const currentNorm = String(session.username || session.sub || '').toLowerCase()
            if (!target || !admins[targetNorm]) {
              res.statusCode = 404
              res.end(JSON.stringify({ error: 'Admin account not found.' }))
              return
            }
            if (targetNorm === currentNorm) {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'You cannot delete your own active account.' }))
              return
            }
            if (Object.keys(admins).length <= 1) {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'Cannot delete the last remaining admin account.' }))
              return
            }
            delete admins[targetNorm]
            writeDevAdmins(admins)
            res.end(JSON.stringify({ ok: true, admins: sanitizeDevAdmins(admins) }))
            return
          }

          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Unsupported auth action.' }))
        } catch (err) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: err.message }))
        }
      })

      server.middlewares.use('/api/images', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')

        if (req.method === 'GET') {
          res.end(JSON.stringify({ configured: true, backend: 'Local Project (menuData.js)', images: {} }))
          return
        }

        if (req.method === 'POST') {
          const session = verifyJwt(getBearerToken(req))
          if (!session) {
            res.statusCode = 401
            res.end(JSON.stringify({ error: 'Session expired or unauthorized.' }))
            return
          }
          try {
            const body = await readJsonBody(req)
            const updates = body.updates || body.images
            if (!updates || typeof updates !== 'object') {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'Invalid payload' }))
              return
            }
            const filePath = resolve(__dirname, 'src/data/menuData.js')
            const count = applyImagesToMenuData(filePath, updates)
            res.end(JSON.stringify({ ok: true, backend: 'Local Project (menuData.js)', count, updatedAt: Date.now() }))
          } catch (err) {
            res.statusCode = 500
            res.end(JSON.stringify({ error: err.message }))
          }
          return
        }

        res.statusCode = 405
        res.end(JSON.stringify({ error: 'Method Not Allowed' }))
      })

      server.middlewares.use('/api/save-menu', async (req, res) => {
        if (req.method === 'POST') {
          try {
            const { images } = await readJsonBody(req)
            if (!images || typeof images !== 'object') {
              res.statusCode = 400
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Invalid payload' }))
              return
            }

            const filePath = resolve(__dirname, 'src/data/menuData.js')
            const count = applyImagesToMenuData(filePath, images)
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ success: true, count }))
          } catch (err) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: err.message }))
          }
        } else {
          res.statusCode = 405
          res.end('Method Not Allowed')
        }
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), menuSavePlugin()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        menu: resolve(__dirname, 'menu.html'),
        menuDir: resolve(__dirname, 'menu/index.html'),
        admin: resolve(__dirname, 'admin.html'),
        adminDir: resolve(__dirname, 'admin/index.html'),
      },
    },
  },
})
