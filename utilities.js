const sendErrorResponse = (res, statusCode, message) => {
    console.log(`${statusCode} Error: ${message}`);
    return res.status(statusCode).json({
        status: 'error',
        message: message,
    });
};

const executeSalesMetricsQuery = async (client, query, params) => {
    console.log(`Executing the following query: ${query}`)
    const results = await client.query(query, params);
    console.log(`The query returned ${results.rows.length} rows`);

    const metrics = results.rows.map(row => ({
        ...row,
        total_revenue: parseFloat(row.total_revenue),
        avg_revenue: parseFloat(row.avg_revenue),
        num_sales_made: parseInt(row.num_sales_made),
        largest_sale: parseInt(row.largest_sale)
    }));
    return metrics;
};

module.exports = {
  sendErrorResponse,
  executeSalesMetricsQuery
}