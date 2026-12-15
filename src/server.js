const { port } = require('./config');
const app = require('./app');
const { startExpiryJob } = require('./jobs/expireOrders');

app.listen(port, () => {
  console.log(`API running on http://localhost:${port}`);
  startExpiryJob();
});
