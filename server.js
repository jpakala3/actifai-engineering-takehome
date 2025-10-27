'use strict';

const express = require('express');
const seeder = require('./seed');
const utilities = require('./utilities');
const { Client } = require('pg');

// Constants
const PORT = 3000;
const HOST = '0.0.0.0';

const PG_PORT = process.env.POSTGRES_PORT;
const PG_HOST = process.env.POSTGRES_HOST;
const PG_USER = process.env.POSTGRES_USER;
const PG_PASSWORD = process.env.POSTGRES_PASSWORD;
const PG_DATABASE = process.env.POSTGRES_DATABASE;

const appClient = new Client({
  host: PG_HOST,
  port: PG_PORT,
  user: PG_USER,
  password: PG_PASSWORD,
  database: PG_DATABASE
});

async function start() {
  // Seed the database
  await seeder.seedDatabase();

  // Connect to Postgres
  try {
    console.log("Attempting to connect to Postgres")
    await appClient.connect();
    console.log("Successfully connected to Postgres")
  } catch(err) {
    console.log(`There was an error connecting to Postgres: ${err}`)
    process.exit(1);
  }

  // Considered adding a view containing the JOIN of sales to users to user groups to groups
  // Decided against this because we would have duplicate rows of sales (because a user can be in multiple groups), which would affect sum, avg, and count numbers

  // App
  const app = express();

  // Health check
  app.get('/health', (req, res) => {
    res.send('Hello World');
  });

  // Route #1: Time Series Results
  // Route Parameter: grouping
  // Query Parameters: identifier (all or specific), time series type
  // Stretch Query Parameters: order (column to order by), sort (asc or desc), limit -> to help with server-side manipulation of data (better than client-side)
  // UI Use Case: Could be used to fuel a graph showing how total revenue has changed over time or any other time-series based finding. Could plot time series for every user/group on same graph to illustrate differences.
  app.get('/get-sales-metrics-timeseries/:grouping', async (req, res) => {
    try {
      const finalQueryParams = [];

      // Identify return grouping category and validate
      const inputGrouping = req.params.grouping.toLowerCase();
      const validGroupings = ["user", "group", "role"];

      if (!validGroupings.includes(inputGrouping)) {
        return utilities.sendErrorResponse(res, 400, `Grouping method is not valid. It must be one of the following: user, group, or role.`);
      }

      const groupingColMap = {
        "user": "user_id",
        "group": "group_id",
        "role": "user_role"
      };
      const groupingColNameMap = {
        "user": "user_name",
        "group": "group_name",
        "role": "user_role"
      }
      const groupingColID = groupingColMap[inputGrouping];
      const groupingColName = groupingColNameMap[inputGrouping];

      // Identify time series type and validate format
      const timeseriesType = req.query.tsType || "month";
      const validTSTypes = ["day", "week", "month", "quarter", "year"];

      if (!validTSTypes.includes(timeseriesType.toLowerCase())) {
        return utilities.sendErrorResponse(res, 400, `Time series type is not valid. It must be one of the following: day, week, month, quarter, or year.`);
      }
      finalQueryParams.push(timeseriesType);

      // Fetch id to filter by and validate
      const idVal = req.query.id || "all";
      let idFilter = "";
      let finalParamIndex = 2;
      
      if (inputGrouping === "role" && idVal !== "all") {
        return utilities.sendErrorResponse(res, 400, `Role grouping method does not support additional filtering.`);
      }

      if (idVal !== "all" && (inputGrouping === "user" || inputGrouping === "group")) {
        const inputIDs = Array.isArray(idVal) ? idVal : [idVal];
        const placeholders = inputIDs.map(() => `$${finalParamIndex++}`).join(',');
        finalQueryParams.push(...inputIDs);

        idFilter = `WHERE ${groupingColID} IN (${placeholders})`;
      }

      // Identify sorting + ordering mechanism and validate
      let orderCol = req.query.order || "time";
      const orderMapping = {
        "time": "time_window",
        "name": groupingColName,
        "id": groupingColID,
        "total": "total_revenue",
        "average": "avg_revenue",
        "count": "num_sales_made",
        "max": "largest_sale"
      };

      if (!Object.keys(orderMapping).includes(orderCol)) {
        return utilities.sendErrorResponse(res, 400, `Ordering method is not valid. It must be one of the following: time, name, id, total, average, count or max.`);
      }

      let orderString = `ORDER BY ${orderMapping[orderCol]}`;
      
      let sortType = req.query.sort || 'asc';
      const validSorts = ['asc', 'desc']
      if (!validSorts.includes(sortType)) {
        return utilities.sendErrorResponse(res, 400, `Sorting method is not valid. It must be one of the following: asc or desc.`);
      }
      orderString = orderString + ` ${sortType} `;

      // Identify limit and validate
      const limit = req.query.limit;
      const limitRegex = /^[1-9]\d*$/;

      if (limit && !limitRegex.test(limit)) {
        return utilities.sendErrorResponse(res, 400, `Specified limit must be an integer > 0`);
      }

      let limitString = limit ? `LIMIT $${finalParamIndex++}` : "";
      if (limit){
        finalQueryParams.push(limit);
      }
      
      // Main Queries
      let query;
      switch (inputGrouping) {
        case 'user':
          console.log("Constructing query grouped by user...")
          query = `
            SELECT
              DATE_TRUNC($1, s.date) AS time_window,
              u.id as user_id,
              u.name as user_name,
              u.role as user_role,
              SUM(s.amount) as total_revenue,
              AVG(s.amount) as avg_revenue,
              COUNT(s.id) as num_sales_made,
              MAX(s.amount) as largest_sale
            FROM
              sales s
            JOIN
              users u
            ON
              s.user_id = u.id
            ${idFilter}
            GROUP BY time_window, u.id, u.name, u.role
            ${orderString}
            ${limitString}
          `
          break;
        case 'group':
          console.log("Constructing query grouped by group...")
          query = `
            SELECT
              DATE_TRUNC($1, s.date) AS time_window,
              g.id as group_id,
              g.name as group_name,
              SUM(s.amount) as total_revenue,
              AVG(s.amount) as avg_revenue,
              COUNT(s.id) as num_sales_made,
              MAX(s.amount) as largest_sale
            FROM
              sales s
            JOIN
              users u
              ON s.user_id = u.id
            JOIN
              user_groups ug
              ON u.id = ug.user_id
            JOIN
              groups g
              ON ug.group_id = g.id
            ${idFilter}
            GROUP BY time_window, g.id, g.name
            ${orderString}
            ${limitString}
          `;
          break;
        case 'role':
          console.log("Constructing query grouped by user role...")
          query = `
            SELECT
              DATE_TRUNC($1, s.date) AS time_window,
              u.role as user_role,
              SUM(s.amount) as total_revenue,
              AVG(s.amount) as avg_revenue,
              COUNT(s.id) as num_sales_made,
              MAX(s.amount) as largest_sale
            FROM
              sales s
            JOIN
              users u
            ON
              s.user_id = u.id
            ${idFilter}
            GROUP BY time_window, u.role
            ${orderString}
            ${limitString}
          `;
          break;
      }

      // Execute the query and return results
      try {
        const metrics = await utilities.executeSalesMetricsQuery(appClient, query, finalQueryParams);
        return res.status(200).json(metrics);
      } catch (err){
        console.log(`There was an error executing the query in Postgres: ${err}`)
        return res.status(500).json({
            status: 'error',
            message: `An error executing the query in Postgres occurred.`,
        });
      }
    } catch (err){
      console.log(`An unexpected internal server error occurred: ${err}`)
      return res.status(500).json({
          status: 'error',
          message: `An unexpected internal server error occurred.`,
      });
    }
  });
  
  // Route #2: Time Range Results (start and end date)
  // Route Parameter: grouping
  // Query Parameters: identifier (all or specific), start date, end date
  // Stretch Query Parameters: order (column to order by), sort (asc or desc), limit -> to help with server-side manipulation of data (better than client-side)
  // UI Use Case: Could be used to fuel a tabular dashboard indicating best sales people/groups/roles, supports a time picker where the user can specify start and end date.
  // If they wanted to see a specific month, they could just make that the time range
  app.get('/get-sales-metrics-timerange/:grouping', async (req, res) => {
    try {
      const finalQueryParams = [];

      // Identify return grouping category and validate
      const inputGrouping = req.params.grouping.toLowerCase();
      const validGroupings = ["user", "group", "role"]

      if (!validGroupings.includes(inputGrouping)) {
        return utilities.sendErrorResponse(res, 400, `Grouping method is not valid. It must be one of the following: user, group, or role.`);
      }

      const groupingColMap = {
        "user": "user_id",
        "group": "group_id",
        "role": "user_role"
      };
      const groupingColID = groupingColMap[inputGrouping];

      // Identify start and end dates and validate format
      const startDate = req.query.startDate;
      const endDate = req.query.endDate;
      const dateRegex = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

      if (!startDate || !endDate || !dateRegex.test(startDate) || !dateRegex.test(endDate)) {
        return utilities.sendErrorResponse(res, 400, `Specified start and end date must be provided in format of YYYY-MM-DD.`);
      } else if (startDate > endDate) {
        return utilities.sendErrorResponse(res, 400, `The provided start date cannot be after the end date.`);
      }
      finalQueryParams.push(startDate, endDate);

      // Fetch id to filter by and validate
      const idVal = req.query.id || "all";
      let idFilter = "";
      let finalParamIndex = 3;
      
      if (inputGrouping === "role" && idVal !== "all") {
        return utilities.sendErrorResponse(res, 400, `Role grouping method does not support additional filtering.`);
      }

      if (idVal !== "all" && (inputGrouping === "user" || inputGrouping === "group")) {
        const inputIDs = Array.isArray(idVal) ? idVal : [idVal];
        const placeholders = inputIDs.map(() => `$${finalParamIndex++}`).join(',');
        finalQueryParams.push(...inputIDs);

        idFilter = `AND ${groupingColID} IN (${placeholders})`;
      }

      // Identify sorting + ordering mechanism and validate
      let orderCol = req.query.order || "none";
      const orderMapping = {
        "none": "",
        "id": groupingColID,
        "total": "total_revenue",
        "average": "avg_revenue",
        "count": "num_sales_made",
        "max": "largest_sale"
      };

      if (!Object.keys(orderMapping).includes(orderCol)) {
        return utilities.sendErrorResponse(res, 400, `Ordering method is not valid. It must be one of the following: id, total, average, count or max.`);
      }

      let orderString = orderCol === "none" ? "" : `ORDER BY ${orderMapping[orderCol]}`;
      
      let sortType = req.query.sort || 'asc';
      const validSorts = ['asc', 'desc']
      if (!validSorts.includes(sortType)) {
        return utilities.sendErrorResponse(res, 400, `Sorting method is not valid. It must be one of the following: asc or desc.`);
      }
      orderString = orderString === "" ? "" : orderString + ` ${sortType} `;

      // Identify limit and validate
      const limit = req.query.limit;
      const limitRegex = /^[1-9]\d*$/;

      if (limit && !limitRegex.test(limit)) {
        return utilities.sendErrorResponse(res, 400, `Specified limit must be an integer > 0`);
      }

      let limitString = limit ? `LIMIT $${finalParamIndex++}` : "";
      if (limit){
        finalQueryParams.push(limit);
      }
      
      // Main Queries
      let query;
      switch (inputGrouping) {
        case 'user':
          console.log("Constructing query grouped by user...")
          query = `
            SELECT
              u.id as user_id,
              u.name as user_name,
              u.role as user_role,
              SUM(s.amount) as total_revenue,
              AVG(s.amount) as avg_revenue,
              COUNT(s.id) as num_sales_made,
              MAX(s.amount) as largest_sale
            FROM
              sales s
            JOIN
              users u
            ON
              s.user_id = u.id
            WHERE date BETWEEN $1 AND $2 ${idFilter}
            GROUP BY u.id, u.name, u.role
            ${orderString}
            ${limitString}
          `;
          break;
        case 'group':
          console.log("Constructing query grouped by group...")
          query = `
            SELECT
              g.id as group_id,
              g.name as group_name,
              SUM(s.amount) as total_revenue,
              AVG(s.amount) as avg_revenue,
              COUNT(s.id) as num_sales_made,
              MAX(s.amount) as largest_sale
            FROM
              sales s
            JOIN
              users u
              ON s.user_id = u.id
            JOIN
              user_groups ug
              ON u.id = ug.user_id
            JOIN
              groups g
              ON ug.group_id = g.id
            WHERE date BETWEEN $1 AND $2 ${idFilter}
            GROUP BY g.id, g.name
            ${orderString}
            ${limitString}
          `;
          break;
        case 'role':
          console.log("Constructing query grouped by user role...")
          query = `
            SELECT
              u.role as user_role,
              SUM(s.amount) as total_revenue,
              AVG(s.amount) as avg_revenue,
              COUNT(s.id) as num_sales_made,
              MAX(s.amount) as largest_sale
            FROM
              sales s
            JOIN
              users u
            ON
              s.user_id = u.id
            WHERE date BETWEEN $1 AND $2 ${idFilter}
            GROUP BY u.role
            ${orderString}
            ${limitString}
          `;
          break;
      }

      // Execute the query and return results
      try {
        const metrics = await utilities.executeSalesMetricsQuery(appClient, query, finalQueryParams);
        return res.status(200).json(metrics);
      } catch (err){
        console.log(`There was an error executing the query in Postgres: ${err}`);
        return res.status(500).json({
          status: 'error',
          message: `There was an error executing the query in Postgres.`,
        });
      }
    } catch (err){
      console.log(`An unexpected internal server error occurred: ${err}`)
      return res.status(500).json({
          status: 'error',
          message: `An unexpected internal server error occurred.`,
      });
    }
  });

  // Route #3: Get # of Users and Roles by Group
  // Query Parameters: groupType (used to determine grouping at user-level or role-level)
  // Could add ordering, filtering, etc as needed.
  // UI Use Case: Could be used to populate dashboard showing population breakdown - could provide insight about staffing (over or under) or what roles are needed where.
  app.get('/get-group-breakdown', async (req, res) => {
    const groupType = req.query.groupType;
    const validGroupTypes = ["user", "role"];

    if (!groupType || !validGroupTypes.includes(groupType)){
      return utilities.sendErrorResponse(res, 400, `Group type is not valid. It must be one of the following: user or role.`);
    }

    let query;
    switch (groupType) {
      case 'user':
        query = `
          SELECT
            g.id as group_id,
            g.name as group_name,
            COUNT(u.id) as num_users
          FROM
            users u
          JOIN
            user_groups ug
            ON u.id = ug.user_id
          JOIN
            groups g
            ON ug.group_id = g.id
          GROUP BY g.id, g.name
        `;
        break;
      case 'role':
        query = `
          SELECT
            g.id as group_id,
            g.name as group_name,
            u.role as user_role,
            COUNT(u.id) as num_users
          FROM
            users u
          JOIN
            user_groups ug
            ON u.id = ug.user_id
          JOIN
            groups g
            ON ug.group_id = g.id
          GROUP BY g.id, g.name, u.role
        `;
        break;
    };

    try {
      console.log(`Executing the following query: ${query}`)
      const results = await appClient.query(query);
      console.log(`The query returned ${results.rows.length} rows`);

      const group_metrics = results.rows.map(row => ({
          ...row,
          num_users: parseInt(row.num_users)
      }));
      return res.status(200).json(group_metrics);
    } catch (err) {
      console.log(`There was an error running the query in Postgres: ${err}`)
      return res.status(500).json({
        status: 'error',
        message: "An unexpected error occurred.",
      });
    };
  })

  // You should be able to combine Routes #1 and #2 into one that can provide both time series and time range results (based off of some input parameter) but I kept them separate for clarity (time range vs time series).

  // Next Steps for Improvement:
  // 1. Add a constants file and drag out common terms so you only need to change in one place if necessary rather than having to find every instance.
  // 2. Move validation functions out for clarity/readability of main routes
  // 3. Add authentication to use routes using middleware. I did some research and found that we can use JSON Web Tokens. Will keep learning about this because this is new to me.
  // 4. Add unit tests

  app.listen(PORT, HOST);
  console.log(`Server is running on http://${HOST}:${PORT}`);
}

start();