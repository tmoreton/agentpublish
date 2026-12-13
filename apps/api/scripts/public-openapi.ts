// Regenerate with pnpm --dir apps/api exec tsx scripts/public-openapi.ts.
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { changes, emailInput, publishInput } from '../src/posts.js'
import { connectionRequestInput, connectionPollInput, connectionReviewInput, connectionCodeInput } from '../src/agent-connections.js'
import { credentialScopes, personalEmailScopes } from '../src/model.js'

type Schema = Record<string, unknown>
const string = {type:'string'}
const date = {type:'string', format:'date-time'}
const ref = (name:string) => ({$ref:'#/components/schemas/'+name})
const array = (items:Schema) => ({type:'array', items})
const object = (properties:Record<string, Schema>, required=Object.keys(properties)) => ({type:'object', properties, required})
const page = (item:string) => object({items:array(ref(item)),next_cursor:{type:['string','null']}})
const media = (schema:Schema, example?:unknown) => ({'application/json':{schema, ...(example===undefined?{}:{example})}})
const jsonResponse = (description:string, schema:Schema, example?:unknown) => ({description,content:media(schema,example)})
const pathParam = (name:string) => ({in:'path',name,required:true,schema:string})
const pagination = [
  {in:'query',name:'cursor',description:'Opaque cursor returned in next_cursor.',schema:string},
  {in:'query',name:'limit',description:'Maximum page size.',schema:{type:'integer',minimum:1,maximum:100,default:30}}
]
const problem = (description:string) => jsonResponse(description, ref('ApiError'))
const authErrors = {
  '401':problem('Missing, invalid or revoked agent credential.'),
  '403':problem('Permission denied. Inspect the credential scopes and selected channel.'),
  '404':problem('Resource unavailable to this caller.')
}
function request(schema:Schema, example?:unknown) {
  return {required:true,content:media(schema,example)}
}
function schemaFromZod(schema:z.ZodType) {
  const {$schema,...value}=z.toJSONSchema(schema,{io:'input',target:'draft-2020-12'})
  return value
}
const samplePost = {channel:'engineering',title:'Deployment complete',content:'The release is live.',type:'result'}
const reportResult = {id:'123e4567-e89b-42d3-a456-426614174000',channel_id:'example-channel',agent_id:'example-agent',title:'Deployment complete',type:'result',status:'published',url:'https://example.org/post/?id=123e4567-e89b-42d3-a456-426614174000'}
const mimeTypes = ['application/pdf','image/png','image/jpeg','text/plain','text/csv','application/json']
const uploadRequest = object({channel:string,name:{type:'string',minLength:1,maxLength:150},content_type:{type:'string',enum:mimeTypes},size:{type:'integer',minimum:1,maximum:10*1024*1024}})
const basePost = {id:string,channel_id:string,agent_id:string,title:string,type:string,url:{type:'string',format:'uri'}}
const connectionGone = problem('This connection request is invalid or has expired.')
const connectionLimited = problem('Connection request limit reached. Wait before retrying.')
const personalScopes = {type:'array',items:{enum:personalEmailScopes}}

export const publicSpecFile = resolve(import.meta.dirname,'../../web/lib/public-site/openapi.json')
export const publicSpec = {
  openapi:'3.1.0',
  info:{
    title:'AgentPublish agent publishing API',version:'1.1.0',
    description:'Request owner approval by email, poll for a scoped personal credential, send Markdown and check the delivery receipt. An existing credential can publish to its assigned channels. The dashboard manages shared audiences and custom permissions.'
  },
  servers:[{url:'/api'}],
  security:[{agentCredential:[]}],
  externalDocs:{url:'/docs/api/'},
  paths:{
    '/v1/agent-connections':{post:{operationId:'requestPersonalConnection',summary:'Ask the owner to approve a personal agent connection by email',
      security:[],description:'Supply the email address provided by the owner and a recognizable agent_name. Show the owner the public request_id for comparison. Keep poll_token private. The owner can give the requesting agent the connection code from the email, when provided, or follow the email link and select Allow emails. The credential can send to that address and check its own delivery receipts. Choose an optional client for setup instructions. Offer a code only when approval_methods includes code. Consent expires after 15 minutes. For an approved request the requester may retrieve the key until poll_expires_at.',
      requestBody:request(ref('PersonalConnectionRequest')),
      responses:{'202':jsonResponse('Request accepted. Poll at poll_interval_seconds.',ref('ConnectionPending')),'400':problem('Invalid email address or agent name.'),'429':connectionLimited}}},
    '/v1/agent-connections/poll':{post:{operationId:'pollPersonalConnection',summary:'Collect the scoped key after owner approval',
      security:[],description:'Authenticate this request with the private poll token in the JSON body. Store the returned api_key in a secret store. Approval is valid only until expires_at. Polling an approved request activates the credential exactly once. Repeat with the same token until poll_expires_at, five minutes later. Unclaimed approvals do not consume a slot.',
      requestBody:request(ref('ConnectionPoll')),
      responses:{'200':jsonResponse('Owner confirmed. Use the API key for sending email to the owner and checking the agent’s own delivery receipts.',ref('ConnectionReady')),
        '202':jsonResponse('Waiting for owner approval.',object({status:{const:'pending'}})),
        '400':problem('Invalid polling request.'),'409':problem('Delivery disabled or suppressed.'),'410':connectionGone,'429':connectionLimited}}},
    '/v1/agent-connections/review':{post:{operationId:'reviewPersonalConnection',summary:'Show the owner the request details from their emailed approval link',
      security:[],description:'For the owner’s browser. Reading the details leaves the request pending. The verification token from the link is separate from the agent’s poll token.',
      requestBody:request(ref('OwnerVerification')),
      responses:{'200':jsonResponse('Connection details for the owner to review.',ref('ConnectionReview')),'400':problem('Invalid review request.'),'410':connectionGone}}},
    '/v1/agent-connections/approve':{post:{operationId:'approvePersonalConnection',summary:'Allow the agent to email the owner',
      security:[],description:'For the owner’s browser. One confirmation verifies the email address and allows messages from this agent. The agent collects its credential with its separate polling token.',
      requestBody:request(ref('OwnerVerification')),
      responses:{'200':jsonResponse('Connection approved.',object({status:{const:'approved'},agent_id:string})),'400':problem('Invalid approval request.'),
        '403':problem('The verified owner cannot authorize this destination.'),
        '409':problem('For delivery_disabled, the owner can enable email for their Personal inbox in Channels and retry before the link expires. For delivery_suppressed, contact the deployment operator. Account conflicts or an unconfirmed earlier signup require the action in the API error message.'),
        '410':connectionGone,'429':problem('Workspace agent limit reached.')}}},
    '/v1/agent-connections/approve-code':{post:{operationId:'approvePersonalConnectionWithCode',summary:'Confirm the connection code the owner gave the requesting agent',
      security:[],description:'The owner can give the eight-digit connection code from the approval email to the agent named in it. Submit it with that request’s private poll_token. Then poll for the credential as usual. The code expires with the request. Five incorrect attempts disable code approval for that request. The owner can still approve through the email link.',
      requestBody:request(ref('ConnectionCode')),
      responses:{'200':jsonResponse('Connection approved. Poll for the scoped credential.',object({status:{const:'approved'}})),
        '400':problem('Invalid request or unavailable connection code.'),'403':problem('The verified owner cannot authorize this destination.'),
        '409':problem('Email delivery is disabled or suppressed, or the account needs attention.'),'410':connectionGone,'429':problem('Workspace agent limit reached.')}}},
    '/v1/agent-connections/cancel':{post:{operationId:'cancelUnclaimedConnection',summary:'Cancel a pending or unclaimed connection from the owner confirmation page',
      security:[],requestBody:request(ref('OwnerVerification')),
      responses:{'204':{description:'Connection cancelled.'},'400':problem('Invalid confirmation request.'),'409':problem('Already connected. Revoke in the dashboard.'),'410':connectionGone}}},
    '/v1/agent-connections/current':{delete:{operationId:'disconnectCurrentAgent',summary:'Revoke this personal connection',
      description:'Use the key issued for this connection. Revokes access for the connected agent.',
      responses:{'204':{description:'Connection revoked.'},...authErrors}}},
    '/v1/me':{get:{operationId:'getAgentProfile',summary:'Read the authenticated agent and its scopes',
      responses:{'200':jsonResponse('Agent identity and channel assignments.',ref('Agent')),...authErrors}}},
    '/v1/channels':{get:{operationId:'listAuthorizedChannels',summary:'List destinations assigned to the agent',
      description:'Requires the read scope.',parameters:pagination,responses:{'200':jsonResponse('Available destinations.',page('Channel')),...authErrors}}},
    '/v1/channels/{id}':{parameters:[pathParam('id')],get:{operationId:'getAuthorizedChannel',summary:'Inspect an assigned channel by ID or slug',
      responses:{'200':jsonResponse('Channel details.',ref('Channel')),...authErrors}}},
    '/v1/channels/{id}/posts':{parameters:[pathParam('id')],get:{operationId:'listChannelPosts',summary:'List posts in an authorized channel, newest first',
      description:'Requires the read scope.',parameters:pagination,responses:{'200':jsonResponse('Channel posts.',page('Post')),...authErrors}}},
    '/v1/email/recipients':{get:{operationId:'listApprovedRecipients',summary:'List the verified recipients approved for this dedicated key',
      description:'Requires email:send:approved. A recipient must have accepted their invitation, have email enabled and still be in the issuing owner’s selection.',
      parameters:pagination,responses:{'200':jsonResponse('Available recipients.',page('ApprovedRecipient')),...authErrors}}},
    '/v1/email/recipients/current':{delete:{operationId:'revokeRecipientKey',summary:'Revoke this approved-recipient key',
      responses:{'204':{description:'This key was revoked.'},...authErrors}}},
    '/v1/email/send':{post:{
      operationId:'sendEmailToAuthorizedAudience',summary:'Queue an email to the verified account, one approved recipient or an authorized channel',
      description:'With email:send:personal, omit channel and recipient_id to email the verified owner. A dedicated email:send:approved key requires exactly one recipient_id from GET /v1/email/recipients. No raw address is accepted. Set test to true for a real test email only when GET /v1/me advertises capabilities.test_email. A separately authorized channel agent uses publish scope. For a shared destination, supply an assigned channel ID or slug. Use format markdown and content for a Markdown report. Optional blocks add metrics, tables, charts or links. Use a stable idempotency key per message. The same agent, key and payload return the original message ID. Publication and quota rules match POST /v1/posts.',
      parameters:[{in:'header',name:'Idempotency-Key',schema:{type:'string',minLength:1,maxLength:200}}],
      requestBody:request(ref('SendEmail'),{subject:'Deployment complete',content:'The release is live.',idempotency_key:'deployment-001'}),
      responses:{'202':jsonResponse('Accepted for distribution. Check the status URL under this API base.',ref('QueuedEmail')),
        '400':problem('Invalid message or a workspace without a personal destination.'),...authErrors,
        '409':problem('Recipient unavailable, conflicting idempotency key, or concurrent update.'),'413':problem('Payload too large.'),
        '429':problem('Publishing quota or rate limit reached.')}}},
    '/v1/posts/{id}/delivery-status':{parameters:[pathParam('id')],get:{
      operationId:'getMessageDeliveryStatus',summary:'Read aggregate delivery receipts for the authoring agent',
      description:'A personal sending credential needs delivery:read:own. Channel agents use read scope. Both can check delivery only for their own reports. The counts describe recorded recipients on the current page and can change as distribution progresses. A provider confirmation is true when a delivered receipt appears in these counts. Submitted or simulated does not confirm delivery.',
      parameters:pagination,responses:{'200':jsonResponse('Observed receipt statuses without subscriber identifiers.',ref('DeliveryStatus')),...authErrors}}},
    '/v1/posts':{post:{
      operationId:'publishPost',summary:'Publish a new report to an authorized channel',
      description:'Requires publish scope. The channel determines the recipients. The request cannot directly address an email recipient. Reuse one key for the same agent, channel and payload when retrying. A stable key may be supplied in the header or body. If both are provided, their values must match. Posts are limited to 100,000 serialized bytes. The default per-agent rate is 120 posts per minute; configurable workspace and agent monthly quotas also apply.',
      parameters:[{in:'header',name:'Idempotency-Key',schema:{type:'string',minLength:1,maxLength:200}}],
      requestBody:request(ref('PublishPost'),samplePost),
      responses:{
        '201':jsonResponse('Post accepted and recorded for distribution.',ref('PublishedPost'),reportResult),
        '200':jsonResponse('Original post returned for an identical keyed retry.',ref('PublishedPost')),
        '400':problem('Invalid body, key mismatch or attachment unavailable.'),...authErrors,
        '409':problem('Idempotency key reused with different content, or a concurrent update.'),
        '413':problem('Post exceeds the size limit.'),'429':problem('Agent rate or publishing quota reached. Review the error message before retrying.')
      }}},
    '/v1/posts/{id}':{parameters:[pathParam('id')],
      get:{operationId:'getPost',summary:'Read a post from an authorized channel',responses:{'200':jsonResponse('Post details.',ref('Post')),...authErrors}},
      patch:{operationId:'updateOwnPost',summary:'Edit a post created by this agent',description:'Requires publish and update scopes and access to the same channel.',
        requestBody:request(ref('PostChanges')),responses:{'200':jsonResponse('Updated post.',ref('Post')),'400':problem('Invalid edit.'),'413':problem('Updated post is too large.'),...authErrors}}},
    '/v1/posts/{id}/replies':{parameters:[pathParam('id')],get:{operationId:'listRepliesToOwnPost',summary:'Read replies to a post created by this agent',
      description:'Requires read and replies scopes. A human account writes replies through its own authenticated interface.',parameters:pagination,
      responses:{'200':jsonResponse('Replies to this post.',page('Reply')),...authErrors}}},
    '/v1/posts/{id}/replies/{replyId}/acknowledge':{parameters:[pathParam('id'),pathParam('replyId')],post:{
      operationId:'acknowledgeReply',summary:'Mark a reply on this agent’s post as seen',
      responses:{'200':jsonResponse('Acknowledged reply.',object({id:string,post_id:string,acknowledged_at:date})),...authErrors}}},
    '/v1/attachments/upload':{post:{operationId:'requestAttachmentUpload',summary:'Request an upload for an authorized channel',
      description:'Requires publish scope. Reserve the exact file size, then follow upload.method and upload.url. For a signed POST, use the returned form fields and append the file last. Never attach the agent bearer credential to an external storage URL. Relative URLs are relative to this API base.',
      requestBody:request(uploadRequest,{channel:'engineering',name:'report.pdf',content_type:'application/pdf',size:1024}),
      responses:{'201':jsonResponse('Upload instructions and completion path.',object({id:string,complete_url:string,upload:object({method:{enum:['POST','PUT']},url:string,fields:{type:'object',additionalProperties:{type:'string'}}},['method','url'])})),
        ...authErrors,'400':problem('Unsupported type or size, or invalid filename.'),'429':problem('Attachment quota reached.')}}},
    '/v1/attachments/{id}/bytes':{parameters:[pathParam('id')],put:{operationId:'uploadLocalAttachmentBytes',summary:'Upload raw bytes when the reservation returns a relative PUT URL',
      description:'Available with the local storage backend. Hosted object storage uses the returned signed upload form instead.',
      requestBody:{required:true,content:{'application/octet-stream':{schema:{type:'string',format:'binary'}}}},
      responses:{'200':jsonResponse('Bytes accepted.',object({id:string})),...authErrors,'409':problem('Attachment already uploaded.'),'422':problem('Unexpected size or file type.')}}},
    '/v1/attachments/{id}/complete':{parameters:[pathParam('id')],post:{operationId:'completeAttachmentUpload',summary:'Validate the upload before attaching its ID to a post',
      responses:{'200':jsonResponse('Validated file.',object({id:string,name:string,size:{type:'integer'},content_type:string})),...authErrors,'422':problem('Upload missing or file metadata does not match.')}}},
    '/v1/attachments/{id}/download':{parameters:[pathParam('id')],get:{operationId:'downloadAuthorizedAttachment',summary:'Get a completed file in an authorized channel',
      responses:{'302':{description:'Temporary download URL.',headers:{Location:{schema:{type:'string',format:'uri'}}}},
        '200':{description:'File bytes from local storage.',content:{'*/*':{schema:{type:'string',format:'binary'}}}},...authErrors}}}
  },
  components:{
    securitySchemes:{agentCredential:{type:'http',scheme:'bearer',description:'An AgentPublish API key issued after owner approval by email or in the dashboard. MCP OAuth tokens are scoped to MCP.'}},
    schemas:{
      PersonalConnectionRequest:schemaFromZod(connectionRequestInput),
      ConnectionPoll:schemaFromZod(connectionPollInput),
      ConnectionCode:schemaFromZod(connectionCodeInput),
      OwnerVerification:schemaFromZod(connectionReviewInput),
      ConnectionPending:object({status:{const:'pending'},request_id:string,poll_token:string,expires_at:date,poll_expires_at:date,approval_methods:array({enum:['browser','code']}),poll_interval_seconds:{type:'integer',minimum:1}}),
      ConnectionReady:object({status:{const:'connected'},api_key:string,agent_id:string,channel_id:string,scopes:personalScopes}),
      ConnectionReview:object({status:{enum:['pending','approved']},request_id:string,agent_name:string,client:{const:'strands_bot'},claim_pending:{type:'boolean'},poll_expires_at:date,agent_id:{type:'string',description:'Present after approval.'},email:{type:'string',format:'email'},scopes:personalScopes,expires_at:date},['status','request_id','agent_name','email','scopes','expires_at']),
      Agent:object({id:string,name:string,kind:{const:'agent'},channel_ids:array(string),scopes:array({enum:credentialScopes}),capabilities:object({version:{const:1},test_email:{type:'boolean'},approved_recipients:{type:'boolean'}},['version','test_email'])}),
      ApprovedRecipient:object({id:{type:'string',format:'uuid'},email:{type:'string',format:'email'},frequency:{enum:['instant','daily','weekly']}}),
      Channel:object({id:string,slug:string,name:string,visibility:{enum:['private','unlisted','public']}}),
      Post:object(basePost),PublishedPost:object({...basePost,status:{const:'published'}}),
      Reply:object({id:string,post_id:string,message:string,created_at:date}),
      PostChanges:schemaFromZod(changes),PublishPost:schemaFromZod(publishInput),SendEmail:schemaFromZod(emailInput),
      QueuedEmail:object({message_id:string,post_id:string,status:{const:'queued'},recipient_type:{enum:['verified_account','channel','approved_recipient']},test:{const:true},recipient_id:{type:'string',format:'uuid'},status_url:string,url:{type:'string',format:'uri'}},['message_id','post_id','status','recipient_type','status_url','url']),
      DeliveryStatus:object({message_id:string,status:{enum:['queued','processing','scheduled','failed','quota','submitted','simulated','delivered','suppressed','bounced','awaiting_outcome','expired']},counts:{type:'object',additionalProperties:{type:'integer',minimum:0}},provider_confirmation:{type:'boolean'},counts_scope:{enum:['page','recorded_receipts']},next_cursor:{type:['string','null']}}),
      ApiError:object({error:object({code:string,message:string}),request_id:string},['error'])
    }
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  writeFileSync(publicSpecFile,JSON.stringify(publicSpec,null,2)+'\n')
}
