select isvoid, IsTransferedToInpatient, LastCreateDateTime, *
from registration
where patientID = '002261117-0037'

select *
from PatientIdentityTracking
where RegistrationNo = 'REG/OP/261117-0207'