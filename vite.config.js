import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import fs from 'fs'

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

// Custom dev middleware plugin to save menu image URLs directly to src/data/menuData.js during local dev
function menuSavePlugin() {
  return {
    name: 'paramount-menu-save',
    configureServer(server) {
      server.middlewares.use('/api/images', async (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')

        if (req.method === 'GET') {
          res.end(JSON.stringify({ configured: true, backend: 'Local Project (menuData.js)', images: {} }))
          return
        }

        if (req.method === 'POST') {
          try {
            const body = await readJsonBody(req)
            if (body.verifyOnly) {
              const pin = String(req.headers['x-admin-pin'] || '').trim().toLowerCase()
              if (pin !== 'paramount' && pin !== '1234') {
                res.statusCode = 401
                res.end(JSON.stringify({ error: 'Invalid admin PIN.' }))
                return
              }
              res.end(JSON.stringify({ ok: true, configured: true, backend: 'Local Project (menuData.js)' }))
              return
            }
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
