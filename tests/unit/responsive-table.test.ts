import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Table } from '@/components/ui/Table'

test('mobile cards and desktop rows both preserve direct actions and render callbacks', () => {
  const html = renderToStaticMarkup(createElement(Table, {
    columns: [
      { key: 'name', header: 'Name' },
      { key: 'actions', header: '' },
      { key: 'custom', header: '', render: row => createElement('button', null, 'Edit ' + row.id) },
    ],
    data: [{ id: 'lead1', name: 'Alex', actions: createElement('button', null, 'Send email') }],
  }))
  const [mobile, desktop] = html.split('<table')
  for (const view of [mobile, desktop]) {
    assert.match(view, /<button>Send email<\/button>/)
    assert.match(view, /<button>Edit lead1<\/button>/)
  }
})
