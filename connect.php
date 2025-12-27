//For the database connection, we need to create a function that will connect to the database and return the database object. We will use PDO (PHP Data Objects) to connect to the database. Here is the code for the function:
<?php
// Connect to the database and return the database object
function connect() {
  $hostname = 'localhost';

  // Set the database name
  $dbname = 'salon';
    
  // Set the username and password with permissions to the database
  $username = 'salon';
  $password = 'salon';
    
  // Create the DSN (data source name) by combining the database type, hostname, and dbname
  $dsn = "mysql:host=$hostname;dbname=$dbname";
    
  // Create the try/catch block here
  try {
    // Connect to the database and return the database object
    return new PDO($dsn, $username, $password);
  } catch (Exception $e) {
    // If an error is thrown, catch it, echo the message, then exit
    echo($e->getMessage());
  }
}