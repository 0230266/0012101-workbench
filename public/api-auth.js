'use strict';
/* 本地鉴权：服务每次启动生成随机 token，由 index.html 的 meta 注入。
 * 这里统一包一层 fetch，所有 /api 请求自动带上 x-workbench-token。
 * 独立成文件，避免改动 app.js / p2-ui.js 的既有逻辑。
 */
(function () {
  var meta = document.querySelector('meta[name="api-token"]');
  var token = (meta && meta.content) || '';
  if (!token || !window.fetch || window.fetch.__authWrapped) return;

  var orig = window.fetch;
  var wrapped = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var isApi = url.indexOf('/api/') === 0 || url.indexOf(location.origin + '/api/') === 0;
    if (!isApi) return orig.call(this, input, init);

    var options = Object.assign({}, init || {});
    var headers = new Headers((init && init.headers) || {});
    headers.set('x-workbench-token', token);
    options.headers = headers;
    return orig.call(this, input, options);
  };
  wrapped.__authWrapped = true;
  window.fetch = wrapped;
})();
