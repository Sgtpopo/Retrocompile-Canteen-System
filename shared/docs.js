const fs = require('fs');
const YAML = require('yaml');
const swaggerUi = require('swagger-ui-express');

function mountDocs(app, yamlPath) {
  const doc = YAML.parse(fs.readFileSync(yamlPath, 'utf8'));
  app.get('/openapi.json', (req, res) => res.json(doc));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(doc, { customSiteTitle: doc.info?.title || 'API docs' }));
}

module.exports = { mountDocs };
