 IF @status='SUCCEEDED' OR (@status IN ('FAILED','CANCELLED') AND ISJSON(@outputs)=1 AND @outputs<>N'[]')
 BEGIN
 IF ISJSON(@outputs)<>1 OR LEFT(LTRIM(@outputs),1)<>'[' THROW 50001,'PIPELINE_OUTPUT_INVALID',1;
 DECLARE @integration_document nvarchar(max),@integration_external bit=0;
 SELECT @integration_document=v.graph_json FROM studio.pipeline_run r JOIN studio.pipeline_version v ON v.pipeline_id=r.pipeline_id AND v.version=r.version WHERE r.run_id=@run;
 IF EXISTS(SELECT 1 FROM OPENJSON(@integration_document,'$.graph.outputs') x WHERE JSON_VALUE(x.value,'$.destination.kind')='typesense') SET @integration_external=1;
 IF @integration_external=1
 BEGIN
  IF (SELECT COUNT(*) FROM OPENJSON(@outputs))<>1 OR (SELECT COUNT(*) FROM OPENJSON(@integration_document,'$.graph.outputs'))<>1
   THROW 50001,'PIPELINE_OUTPUT_INVALID',1;
  DECLARE @receipt nvarchar(max)=(SELECT value FROM OPENJSON(@outputs));
  DECLARE @expected_output nvarchar(max)=(SELECT value FROM OPENJSON(@integration_document,'$.graph.outputs'));
  IF JSON_VALUE(@receipt,'$.kind')<>'typesense' OR JSON_VALUE(@receipt,'$.id')<>JSON_VALUE(@expected_output,'$.id')
   OR JSON_VALUE(@receipt,'$.connection_id')<>JSON_VALUE(@expected_output,'$.destination.connection_id')
   OR JSON_QUERY(@receipt,'$.metrics') IS NULL THROW 50001,'PIPELINE_OUTPUT_INVALID',1;
  INSERT studio.pipeline_destination_result(run_id,output_node_id,destination_kind,connection_id,metrics_json)
   VALUES(@run,JSON_VALUE(@receipt,'$.id'),'typesense',TRY_CONVERT(uniqueidentifier,JSON_VALUE(@receipt,'$.connection_id')),JSON_QUERY(@receipt,'$.metrics'));
 END
 ELSE
 BEGIN
 __LEGACY_SUCCESS__
 END;
 END;
