-- Iceberg JDBC-catalog tables for Trino, created when the postgres dev
-- container initializes. The reData server owns its own application schema
-- via goose migrations embedded in the binary; these tables are Trino's
-- infrastructure, not application schema.
--
-- Trino >= 414 does not auto-create these (trinodb/trino#17744).
-- Content is kept identical to the k8s postgres-init ConfigMap
-- (k8s/postgres.yaml) and to deploy/trino's expectations; change both
-- together.
CREATE TABLE iceberg_tables
(
    catalog_name               VARCHAR(255) NOT NULL,
    table_namespace            VARCHAR(255) NOT NULL,
    table_name                 VARCHAR(255) NOT NULL,
    metadata_location          VARCHAR(1000),
    previous_metadata_location VARCHAR(1000),
    PRIMARY KEY (catalog_name, table_namespace, table_name)
);

CREATE TABLE iceberg_namespace_properties
(
    catalog_name   VARCHAR(255) NOT NULL,
    namespace      VARCHAR(255) NOT NULL,
    property_key   VARCHAR(255),
    property_value VARCHAR(1000),
    PRIMARY KEY (catalog_name, namespace, property_key)
);
