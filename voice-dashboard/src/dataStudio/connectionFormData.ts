export type Form = { connection_name: string; server_host: string; server_port: number; database_name: string; login_username: string; password: string; encrypt_transport: boolean; trust_server_certificate: boolean; connection_timeout_seconds: number };
export const empty: Form = { connection_name: '', server_host: '', server_port: 1433, database_name: '', login_username: '', password: '', encrypt_transport: true, trust_server_certificate: false, connection_timeout_seconds: 10 };
export const pendingConnectors = new Set(['bigquery', 'azure_sql', 'mysql', 'mariadb', 'redshift']);
export const enterprisePreviews = new Set(['oracle','mongodb','snowflake']);
export const universalPreviews: Record<string, {category:string; description:string; fields:string[]}> = {
 rest:{category:'API',description:'HTTP REST endpoints',fields:['Base URL','Authentication type','HTTP method']},
 odata:{category:'API',description:'OData enterprise services',fields:['Service root URL','OData version','Authentication type']},
 google_sheets:{category:'File',description:'Online spreadsheets',fields:['Spreadsheet ID','Sheet name','Google Cloud project ID']},
 azure_blob:{category:'Cloud',description:'Azure object storage',fields:['Storage account','Container','Blob prefix']},
 amazon_s3:{category:'Cloud',description:'AWS object storage',fields:['AWS region','Bucket','Object prefix']},
 sftp:{category:'File',description:'Secure file transfer',fields:['Server host','Port (22)','Remote directory','Username']},
};
export const connectorLabels: Record<string,string> = {sqlserver:'SQL Server', postgresql:'PostgreSQL', typesense:'Typesense', bigquery:'Google BigQuery', azure_sql:'Microsoft Azure SQL Database', mysql:'MySQL', mariadb:'MariaDB', oracle:'Oracle Database', mongodb:'MongoDB', snowflake:'Snowflake', redshift:'Amazon Redshift'};
export const nativeTrial = import.meta.env.VITE_STUDIO_NATIVE_CONNECTIONS_TRIAL === 'YES_LOCAL_ONLY';

export function connectorPort(id: string) {
  return ({ typesense:443, bigquery:443, snowflake:443, oracle:1521, mongodb:27017, redshift:5439, postgresql:5432, mysql:3306, mariadb:3306 } as Record<string, number>)[id] ?? 1433;
}
