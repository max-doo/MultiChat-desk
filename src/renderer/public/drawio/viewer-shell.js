/* global GraphViewer, Editor, Graph, mxUtils, XMLSerializer */
;(function () {
  var host = document.getElementById('host')
  var viewer = null
  var pendingExport = null
  var drag = null
  var lastPointer = { x: 0, y: 0 }
  var centerTimer = null
  var cursor = 'default'
  var theme = 'light'
  var readyTimer = null

  function post(message, transfer) {
    parent.postMessage(message, '*', transfer || [])
  }

  function fail(error) {
    post({ type: 'drawio:error', message: error && error.message ? error.message : String(error) })
  }

  function parseDiagram(xml) {
    var doc = mxUtils.parseXml(xml)
    if (!doc || !doc.documentElement) throw new Error('无法解析 drawio XML')
    return doc.documentElement
  }

  function applyTheme(nextTheme, updateViewer) {
    theme = nextTheme === 'dark' ? 'dark' : 'light'
    document.documentElement.dataset.readerTheme = theme
    document.documentElement.style.colorScheme = theme
    var background = theme === 'dark' ? '#1e1e1e' : '#ffffff'
    document.documentElement.style.background = background
    document.body.style.background = background
    if (updateViewer !== false && viewer && viewer.graph && viewer.graph.container) {
      viewer.darkMode = theme
      viewer.darkModeChanged()
    }
  }

  function mount(xml, name) {
    if (viewer) {
      // GraphViewer 在构造时给 matchMedia 挂了匿名监听，destroy 不会解绑；
      // 旧实例若在之后响应媒体查询，会对已置空的 graph.container 调 classList。
      viewer.darkModeChanged = function () {}
      if (viewer.graph && typeof viewer.graph.destroy === 'function') {
        viewer.graph.destroy()
      }
    }
    viewer = null
    host.innerHTML = ''
    viewer = new GraphViewer(host, parseDiagram(xml), {
      toolbar: 'pages layers',
      'toolbar-position': 'bottom',
      'toolbar-nohide': true,
      'viewer-ui': 'modern',
      'auto-fit': false,
      resize: false,
      nav: false,
      border: 0,
      title: name || '',
      'dark-mode': theme
    })
    fillHost()
    fitAndCenter()
    var selectPage = viewer.selectPage
    viewer.selectPage = function (index) {
      selectPage.call(viewer, index)
      window.setTimeout(fitAndCenter, 0)
    }
    // 构造项 dark-mode 已让 GraphViewer 应用深色查看器状态；这里只同步页面底色。
    applyTheme(theme, false)
    post({ type: 'drawio:loaded' })
  }

  function fillHost() {
    host.style.width = '100%'
    host.style.height = '100%'
  }

  function fitAndCenter() {
    if (!viewer || !viewer.graph) return
    var graph = viewer.graph
    var view = graph.view
    var width = host.clientWidth
    var height = host.clientHeight
    if (!width || !height) return
    var padding = 24
    view.setScale(1)
    view.setTranslate(0, 0)
    var bounds = graph.getGraphBounds()
    if (!bounds.width || !bounds.height) return
    var scale = Math.min(
      (width - padding * 2) / bounds.width,
      (height - padding * 2) / bounds.height
    )
    if (!isFinite(scale) || scale <= 0) return
    view.setScale(scale)
    view.setTranslate(
      (width - bounds.width * scale) / 2 / scale - bounds.x,
      (height - bounds.height * scale) / 2 / scale - bounds.y
    )
    view.validate()
  }

  function scheduleCenter() {
    if (centerTimer) clearTimeout(centerTimer)
    centerTimer = setTimeout(function () {
      centerTimer = null
      fitAndCenter()
    }, 50)
  }

  function resetView() {
    fitAndCenter()
    post({ type: 'drawio:fitted' })
  }

  function readBlob(blob) {
    return blob.arrayBuffer().then(function (buffer) {
      return new Uint8Array(buffer)
    })
  }

  function exportAs(format, requestId) {
    if (!viewer || !viewer.graph) {
      post({
        type: 'drawio:export-error',
        requestId: requestId,
        message: '图表尚未加载'
      })
      return
    }
    if (pendingExport) {
      post({
        type: 'drawio:export-error',
        requestId: pendingExport.requestId,
        message: '已有导出任务进行中'
      })
      pendingExport = null
    }
    var graph = viewer.graph
    var background = viewer.isDarkMode() ? 'dark' : 'light'
    pendingExport = { format: format, requestId: requestId }
    var pending = pendingExport
    var done = function (payload, transfer) {
      if (pendingExport !== pending) return
      pendingExport = null
      post(
        {
          type: 'drawio:export',
          requestId: pending.requestId,
          format: format,
          payload: payload
        },
        transfer
      )
    }
    var failed = function (error) {
      if (pendingExport !== pending) return
      pendingExport = null
      post({
        type: 'drawio:export-error',
        requestId: pending.requestId,
        message: error && error.message ? error.message : String(error)
      })
    }

    try {
      if (format === 'svg') {
        var svg = graph.getSvg(
          Editor.getDefaultPageBackgroundColor(),
          1,
          Editor.defaultBorder,
          null,
          null,
          true,
          null,
          null,
          null,
          false,
          null,
          background
        )
        viewer.editor.convertImages(
          svg,
          function (converted) {
            try {
              var text =
                Graph.xmlDeclaration +
                '\n' +
                new XMLSerializer().serializeToString(converted)
              done(text)
            } catch (error) {
              failed(error)
            }
          },
          failed
        )
      } else {
        var mime = format === 'jpg' ? 'jpeg' : format
        viewer.editor.exportToCanvas(
          function (canvas) {
            try {
              canvas.toBlob(
                function (blob) {
                  if (!blob) {
                    failed(new Error('导出图像失败'))
                    return
                  }
                  readBlob(blob).then(function (bytes) {
                    done(bytes, [bytes.buffer])
                  }, failed)
                },
                'image/' + mime,
                0.95
              )
            } catch (error) {
              failed(error)
            }
          },
          null,
          null,
          null,
          failed,
          null,
          true,
          2,
          false,
          false,
          null,
          graph,
          Editor.defaultBorder,
          null,
          null,
          background
        )
      }
    } catch (error) {
      failed(error)
    }
  }

  function forwardPointer(type, event) {
    if (type === 'down') {
      if (event.target.closest && event.target.closest('.geSmViewer')) return
      drag = { x: event.screenX, y: event.screenY, moved: false }
      lastPointer = { x: event.screenX, y: event.screenY }
      setCursor('grabbing')
      post({ type: 'drawio:pan-start' })
      try {
        document.body.setPointerCapture(event.pointerId)
      } catch (error) {
        /* pointer capture 不可用时仍可依赖 window 监听 */
      }
      return
    }
    if (!drag) return
    if (type === 'move') {
      var dx = event.screenX - lastPointer.x
      var dy = event.screenY - lastPointer.y
      if (!drag.moved && Math.hypot(event.screenX - drag.x, event.screenY - drag.y) > 3) {
        drag.moved = true
      }
      if (drag.moved) {
        post({ type: 'drawio:pan', dx: dx, dy: dy })
        lastPointer = { x: event.screenX, y: event.screenY }
      }
    } else if (type === 'up') {
      drag = null
      setCursor(cursor)
      post({ type: 'drawio:pan-end' })
    }
  }

  function setCursor(value) {
    document.body.classList.toggle('drawio-grab', value === 'grab')
    document.body.classList.toggle('drawio-grabbing', value === 'grabbing')
    document.documentElement.style.cursor = value
    document.body.style.cursor = value
  }

  window.addEventListener('message', function (event) {
    var data = event.data
    if (!data || typeof data.type !== 'string') return
    if (data.type === 'drawio:load') {
      if (readyTimer) {
        window.clearInterval(readyTimer)
        readyTimer = null
      }
      try {
        applyTheme(data.theme, false)
        mount(data.xml, data.name)
      } catch (error) {
        fail(error)
      }
    } else if (data.type === 'drawio:set-theme') {
      applyTheme(data.theme)
    } else if (data.type === 'drawio:export') {
      exportAs(data.format, data.requestId)
    } else if (data.type === 'drawio:cursor') {
      cursor = data.cursor || 'default'
      if (!drag) setCursor(cursor)
    } else if (data.type === 'drawio:fit') {
      resetView()
    }
  })

  window.addEventListener('resize', function () {
    fillHost()
    scheduleCenter()
  })

  window.addEventListener(
    'wheel',
    function (event) {
      event.preventDefault()
      post({ type: 'drawio:wheel', deltaY: event.deltaY })
    },
    { passive: false }
  )
  window.addEventListener('pointerdown', function (event) {
    if (event.button !== 0) return
    forwardPointer('down', event)
  })
  window.addEventListener('pointermove', function (event) {
    forwardPointer('move', event)
  })
  window.addEventListener('pointerup', function () {
    forwardPointer('up')
  })
  window.addEventListener('pointercancel', function () {
    forwardPointer('up')
  })
  window.addEventListener('dblclick', function (event) {
    if (event.target.closest && event.target.closest('.geSmViewer')) return
    post({ type: 'drawio:dblclick' })
  })
  window.addEventListener('keydown', function (event) {
    var key = event.key
    if (key === '=' || key === '+' || key === '-') {
      event.preventDefault()
      post({ type: 'drawio:zoom-step', direction: key === '-' ? -1 : 1 })
    } else if (key === '0') {
      event.preventDefault()
      post({ type: 'drawio:zoom-reset' })
    }
  })

  window.addEventListener('error', function (event) {
    fail(event.error || new Error(event.message))
  })

  // 父级监听可能在 iframe 脚本执行后才挂上；持续握手直到收到首次 load。
  post({ type: 'drawio:ready' })
  readyTimer = window.setInterval(function () {
    post({ type: 'drawio:ready' })
  }, 300)
})()
