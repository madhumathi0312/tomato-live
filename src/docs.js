import { Router } from 'express';

const str = { type: 'string' }, num = { type: 'number' }, int = { type: 'integer' };
const obj = (properties) => ({ type: 'object', properties });
const geo = obj({ lat: num, lng: num });
const paths = {};
function add(method, path, summary, body, auth = true, header) {
  const params = [...path.matchAll(/{(\w+)}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: str }));
  if (header) params.push({ name: header, in: 'header', required: true, schema: str });
  (paths[path] ||= {})[method] = {
    summary, parameters: params, security: auth ? [{ bearer: [] }] : [],
    ...(body && { requestBody: { content: { 'application/json': { schema: body } } } }),
    responses: { 200: { description: 'Success' }, 201: { description: 'Created' },
      default: { description: 'Error: {error:{code,message,details}}' } },
  };
}
const login = obj({ email: str, password: str });
add('post', '/api/auth/register', 'Register', obj({ email: str, password: str, role: str }), false);
add('post', '/api/auth/login', 'Login', login, false);
add('post', '/api/orders', 'Create order (customer)', obj({ restaurant_id: str,
  items: { type: 'array', items: obj({ name: str, qty: int, price: num }) }, delivery: geo }), true, 'Idempotency-Key');
add('get', '/api/orders/{id}', 'Get order');
add('post', '/api/orders/{id}/status', 'Change status', obj({ status: str }));
add('get', '/api/orders/{id}/track', 'Live tracking (SSE)');
add('post', '/api/riders/{id}/location', 'Rider location ping', geo);
add('get', '/api/riders/{id}/offers', 'Pending offers');
add('post', '/api/riders/{id}/offers/{offerId}/accept', 'Accept offer');
add('post', '/api/payments/webhook', 'Payment webhook', obj({ id: str, type: str,
  data: obj({ order_id: str, amount: num }) }), false, 'X-Signature');
add('post', '/api/support/ask', 'AI support (customer)', obj({ question: str, order_id: str }));
add('get', '/api/support/delays', 'Delay report (admin)');
add('post', '/api/eval/actors', 'Test actors (env flag)', obj({ riders: int, restaurants: int, customers: int, near: geo, rider_capacity: int }), false);

const spec = { openapi: '3.0.3', info: { title: 'Tomato Live', version: '1.0.0' },
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, paths };
const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14';

export const docsRouter = Router();
docsRouter.get('/openapi.json', (req, res) => res.json(spec));
docsRouter.get('/docs', (req, res) => res.type('html').send(
  `<link rel="stylesheet" href="${CDN}/swagger-ui.css"><div id="ui"></div>
<script src="${CDN}/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({ url: '/openapi.json', dom_id: '#ui' })</script>`));
