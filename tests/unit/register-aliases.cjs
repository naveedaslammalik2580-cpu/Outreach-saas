/**
 * Resolves the "@/..." path alias for compiled unit tests.
 *
 * tsc does not rewrite path aliases at emit, so map them onto the build output
 * before Node's test runner loads anything.
 */
const path = require('path')
const Module = require('module')

const ROOT = path.resolve(__dirname, '..', '..', '.test-build')
const originalResolve = Module._resolveFilename

Module._resolveFilename = function (request, ...rest) {
  if (typeof request === 'string' && request.startsWith('@/')) {
    request = path.join(ROOT, request.slice(2))
  }
  return originalResolve.call(this, request, ...rest)
}
